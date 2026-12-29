/**
 * Modul: Doku-Seiten (GitHub Pages) - Struktur- und Drift-Guard
 * Zweck: Die fünf Seiten unter `docs/` sind eigenständige Dateien ohne Build-Schritt
 *        und ohne Framework. Was sie behaupten, steht handgepflegt an mehreren
 *        Stellen gleichzeitig - und genau daran ist es wiederholt auseinander
 *        gelaufen. Diese Suite hält die fünf Kopplungen, die schon gerissen sind:
 *
 *        (1) Kein Quelltextkommentar rendert als sichtbarer Text.
 *            Der Sektionsumbau vom 2026-08-16 hat einen Kommentar in zwei
 *            Hälften geschnitten. Die Schlusszeile stand danach als Textknoten
 *            bei 32 % Scrolltiefe auf der Seite, der Kopf blieb unterminiert
 *            zurück und verschluckte die nächste Kommentar-Marke. Weder
 *            Kontrast- noch Überlauf- noch Konsolenprüfung sieht so etwas, und
 *            Sektions-Screenshots erst recht nicht: der Rest stand ZWISCHEN
 *            zwei Sektionen.
 *
 *        (2) Die Substitutionstabelle stimmt wörtlich mit der README überein.
 *            Die zehn Zeilen in `docs/index.html` sind aus der README-Tabelle
 *            übernommen. Nichts hielt sie zusammen.
 *
 *        (3) Die Seite zeigt genau die Module der README-Modultabelle und nennt
 *            selbst keine Modulzahl (die steht nur in der README). "Die übrigen
 *            dreizehn" stand über vierzehn Karten, weil das achtzehnte Modul
 *            dazukam und die Zahl im Absatz darüber nicht. Seit 2026-09-29
 *            steht ein ausgeschriebenes Zahlwort nur noch dort, wo die Suite es
 *            nachzählt; dazu OpenAPI-Version gegen `server/openapi.js` und die
 *            Outbound-Liste gegen die README.
 *
 *        (4) Jede referenzierte Aufnahme hat ihre zwei WebP-Ableitungen, in
 *            BEIDEN Sprachordnern. `onerror` greift nur bei FEHLENDEN Dateien,
 *            nicht bei veralteten - eine fehlende Ableitung fällt still auf das
 *            5-10x größere PNG zurück.
 *
 *        (5) Die Wörterbücher sind vollständig und deckungsgleich. Ein `data-t`
 *            ohne Eintrag rendert stumm den englischen Fallback, auch auf der
 *            deutschen Seite.
 *
 *        (6) Jede Sektion schliesst genau die `div`s, die sie oeffnet.
 *            Ein einziges ueberzaehliges `</div>` in `.showcase` schloss dort
 *            `.wrap` statt `.feat-grid`; alles danach - Modulraster, Vorspann,
 *            Telefonreihe, Abgrenzungsabsatz - fiel aus dem 1152px-Container.
 *            `.mod-grid` mass danach `left:0 width:1440 padding:0`, mobil
 *            klebten die Karten bei `left:0/right:390` an beiden Bildschirm-
 *            raendern. Vier Prueflaeufe haben es nicht gesehen, weil alle nach
 *            UEBERLAUF fragten: volle Viewport-Breite laeuft nicht ueber,
 *            `scrollWidth > clientWidth` bleibt still. Der Browser repariert
 *            solches Markup klaglos, deshalb ist auch die Konsole leer. Was
 *            fehlte, war die Frage nach der BILANZ.
 *
 *        (7) Ein Telefonrahmen hat die Proportion eines Telefons.
 *            Vier Stellen zeichnen denselben Handyrahmen (26px Ecke, 4px Steg),
 *            zwei davon standen auf erfundenen Zuschnitten: `.feat-phone` auf
 *            1320/1780 und `.mod-shot img` auf 1320/1900, waehrend `.hero-float
 *            img` und der schmale Galerierahmen daneben das echte Mass 1320/2867
 *            fuehrten. Dasselbe Objekt sprach auf einer Seite zwei Sprachen, und
 *            die beiden falschen Kaesten machten aus dem Telefon ein gedrungenes
 *            Tablet - 200x270 statt 200x434. Kein Kontrast-, Ueberlauf- oder
 *            Bilanz-Guard sieht das: die Aufnahme darin ist unverzerrt, nur
 *            unten abgeschnitten. Der Guard fragt deshalb nach der QUELLE des
 *            Verhaeltnisses (ein Name, `--ar-phone`) und danach, ob dieser Name
 *            noch das misst, was die Aufnahmen wirklich sind.
 *
 *        (8) Die Installationsseite sagt, was die Dateien tun, die sie
 *            beschreibt. Port-Variable und Datenordner aus docker-compose.yml,
 *            der Platzhalter aus server/auth.js und .env.example, jede
 *            heruntergeladene Datei im Repository, jeder Anker in die
 *            installation.md, jeder seiteninterne Link auf einen Tab-Slug statt
 *            auf den Tab-Knopf. Anlass: `down -v` bei Host-Ordnern,
 *            `3000:3000` statt OIKOS_HTTP_PORT, `#tab-docker` (2026-09-29).
 *
 *        (9) Die Modulsektion ist gegliedert wie das Menue der App: Gruppen,
 *            Zuordnung und Reihenfolge aus `public/router.ts`, Gruppennamen aus
 *            `public/locales/{en,de}.json` (2026-09-29).
 *
 *       (10) Jede Zusage der Familien-Sektion haengt an einer Stelle im Code
 *            (Display-Schreibrecht, Offline-Cache, Zugriffsstufen, Kinderrolle,
 *            HTTPS-Bedingung fuer Push).
 *
 *       (11) Jedes Ziel des Sprungmenues ist eine Sektion der Seite.
 *
 *       (12) Die Farben der Seite folgen der App, und geteilte Regeln stehen
 *            einmal: die Familientoene in `docs/assets/site.css` gegen
 *            `public/styles/tokens.css`, die Modulzuordnung gegen deren
 *            `--module-*`, die beiden Dark-Listen gegeneinander; die
 *            Rechtsseiten ohne eigene Kopie von `docs/assets/legal.css`
 *            (2026-09-29).
 *
 *       (13) Bedienung und Laden: Transitionen nennen ihre Eigenschaften und
 *            bewegen kein Layout, Textlinks sind unterstrichen, jedes Tag ist
 *            geschlossen, das Sprungmenue schliesst per Escape und
 *            Fokusverlust, das LCP-Bild hat Vorrang und reservierten Platz,
 *            und das Woerterbuch steht vor dem Rest der Seite (2026-09-29).
 *
 *       (14) Suchmaschinen, Symbole und Belege: JSON-LD gegen LICENSE, Build-
 *            Workflow und canonical, Sitemap gegen die Seitenliste, robots.txt,
 *            Favicons und apple-touch-icon vorhanden, meta description in beiden
 *            Sprachen, Beleg-Links auf Ziele, die die Aussage belegen, und die
 *            englische Zusammenfassung im Impressum auf die englische
 *            Datenschutzerklaerung (2026-09-29).
 *
 *       (15) Die Installationsseite haelt jeden Weg bis zum Ende: Proxmox holt
 *            seine Vorlage per pveam, installiert ein Paket, das es in Debian 13
 *            gibt, und fuehrt die Docker-Schritte im eigenen Panel (der Link in
 *            den Docker-Tab warf den Leser aus dem Proxmox-Scope); der Web-
 *            Installer nennt den SSH-Tunnel, solange er nur auf 127.0.0.1
 *            lauscht; Fehlerbehebung, "Go further" und Updates tragen jeden
 *            Compose-Befehl als Docker/Podman-Paar; Umbrel hat einen eigenen
 *            Scope, TrueNAS sagt "optional" wie sein Formular; die
 *            Schluesselentscheidung steht vor dem Start (2026-09-29, Runde 2).
 *
 *       (16) Die Zusagen der Landing-Page aus Runde 2 (2026-09-29): der Vorrat
 *            setzt per Tipp auf die Liste und erinnert nur an Ablaufdaten, die
 *            Punkte gehen an die erledigende Person, und jede Aussage der
 *            Sicherheitsfrage haengt an ihrer Stelle im Server. Dazu unter (2)
 *            das kurze Band gegen beide READMEs, unter (3) die Modulzahl ueber
 *            Namen statt Klassen, unter (9) die Kontakte in ihrer Menuegruppe.
 *
 *       (17) Handwerk aus Runde 2 (2026-09-29, R3): keine Aufnahme traegt ein
 *            PNG-src im Markup (der Lazy-Loader holte am Schirm eine 414-KB-PNG
 *            vor dem Theme-/Sprachtausch), jede hat ihre <noscript>-Kopie; kein
 *            Motiv steht zweimal auf der Landing; der Handoff-Punkt faehrt vom
 *            Pfeil los, nicht ueber das Label; die ueberspannte Modulkarte gibt
 *            ihren Ueberschuss an EINE 1fr-Reihe; alle fuenf Seiten tragen die
 *            eine Leiste aus site.css; das Glas hat die Fallbacks der App fuer
 *            reduzierte Transparenz und mehr Kontrast; die Plattformkarte hebt
 *            sich hoechstens 1px wie die Karten der App.
 *
 *       (19) Platz und Rhythmus (S2, 2026-10-24): jede Sektion der Startseite
 *            und der Installationsseite liest ihren senkrechten Abstand aus der
 *            fliessenden Skala --sec-s/-m/-l in site.css statt eigener Pixel
 *            (vorher 88/96/100/110px fest, am Telefon 20,3 Bildschirme); der
 *            Nach-oben-Knopf ist EIN Bauteil (site.css + site.js, kein
 *            Seitenskript, keine Seitenregel), und am Telefon schwebt neben der
 *            Install-Pille keine zweite Pille.
 *
 * Ausführen: node --test test/test-docs-landing.js   (bzw. npm run test:docs-landing)
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { dictBlock, dictValue, decodeEntities, stripTags, unescapeJs } from './docs-dict.js';
import { eachRule } from './css-rules.js';
import { probeAuth } from './helpers/auth-probe.js';
import { PLACEHOLDER_PREFIX } from '../tools/installer/field-checks.js';
import { appSourceAsJs } from './app-sources.js';
import { routerSource } from './page-files.js';
import { readFileSync } from './read-source.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DOCS = resolve(ROOT, 'docs');
const SHOTS = resolve(DOCS, 'screenshots');
const PAGES = ['index.html', 'install.html', 'datenschutz.html', 'impressum.html', 'privacy.html'];

const read = (p) => readFileSync(resolve(DOCS, p), 'utf8');
/**
 * Entities aufloesen und Woerterbuch-Bloecke schneiden - beides aus
 * `docs-dict.js`, weil `test-readme-consistency.js` dieselben Bloecke liest.
 * Zwei Kopien desselben Extraktors haben in diesem Repo schon zweimal zwei
 * verschiedene Blindstellen behalten (siehe den Kopf von `css-rules.js`).
 */
const decode = decodeEntities;

// ── (1) Kein Kommentar rendert als Text ──────────────────────────────────────

/**
 * Kommentare entfernen und schauen, was an Kommentar-Syntax übrig bleibt.
 *
 * Bewusst so herum und nicht als Zählung von `<!--` gegen `-->`: die war beim
 * echten Schaden AUSGEGLICHEN. Der abgetrennte Rest hatte ein `-->` und der
 * unterminierte Kopf ein `<!--`, die Bilanz stimmte also, während beide Hälften
 * kaputt waren. Ein Guard, der Paare zählt, wäre hier grün gewesen.
 *
 * `--!>` schliesst einen Kommentar genauso wie `-->` (HTML-Parser, "comment end
 * bang state"). Ohne diese Variante haette der Guard einen so geschlossenen
 * Kommentar fuer unterminiert gehalten und Fehlalarm geschlagen.
 * (CodeQL js/bad-tag-filter, PR #782.)
 */
const COMMENT_END = /--!?>/g;
const COMMENT = /<!--[\s\S]*?--!?>/g;

/**
 * In einem Durchgang zu entfernen reicht nicht: `<!<!-- x -->-- y -->` setzt
 * beim Herausschneiden des inneren Kommentars ein neues `<!--` zusammen, das der
 * erste Lauf nie gesehen hat. Es wird deshalb wiederholt, bis sich nichts mehr
 * aendert. (CodeQL js/incomplete-multi-character-sanitization, PR #782.)
 */
function stripComments(html) {
  let prev;
  let out = html;
  do { prev = out; out = out.replace(COMMENT, ''); } while (out !== prev);
  return out;
}

function commentDamage(html) {
  const stripped = stripComments(html);
  const strayClose = [...stripped.matchAll(COMMENT_END)].map((m) => ({
    line: stripped.slice(0, m.index).split('\n').length,
    context: stripped.slice(Math.max(0, m.index - 60), m.index + 3).replace(/\s+/g, ' ').trim(),
  }));
  const unterminated = (stripped.match(/<!--/g) || []).length;
  return { strayClose, unterminated };
}

for (const page of PAGES) {
  test(`${page}: kein Kommentarrest steht als sichtbarer Text im Dokument`, () => {
    const { strayClose, unterminated } = commentDamage(read(page));
    assert.equal(
      strayClose.length, 0,
      `Kommentar-Ende ausserhalb eines Kommentars (rendert als Text):\n` +
      strayClose.map((s) => `  Zeile ~${s.line}: …${s.context}`).join('\n')
    );
    assert.equal(unterminated, 0, 'nicht geschlossener <!-- Kommentar: verschluckt allen Text bis zum nächsten -->');
  });
}

test('der Kommentar-Guard erkennt den Schaden, gegen den er gebaut ist', () => {
  // Gegenprobe gegen den ECHTEN alten Stand: ein Kommentar, dessen Schlusszeile
  // abgetrennt wurde, plus der unterminierte Kopf. Die Paar-Bilanz ist hier
  // ausgeglichen (je ein <!-- und ein -->), der Schaden trotzdem da.
  const broken = [
    '</section>',
    '     with modules the reader has just been introduced to. -->',
    '<section class="handoff">',
    '</section>',
    '<!-- HANDOFFS - the payoff for the feature list above. Each row is one piece',
    '     of data crossing from the module that produces it to the module that',
    '<section class="longevity">',
  ].join('\n');

  assert.equal((broken.match(/<!--/g) || []).length, (broken.match(/--!?>/g) || []).length,
    'Vorbedingung: die Paar-Bilanz ist ausgeglichen, ein zaehlender Guard waere hier gruen');

  const { strayClose, unterminated } = commentDamage(broken);
  assert.equal(strayClose.length, 1, 'der abgetrennte Rest muss gefunden werden');
  assert.match(strayClose[0].context, /introduced to\. -->/);
  assert.equal(unterminated, 1, 'der unterminierte Kopf muss gefunden werden');
});

// ── (2) Substitutionstabelle == README ───────────────────────────────────────

/**
 * Seit Runde 2 der Critique (2026-09-29) ist `#swap` ein kurzes Band: je Zeile
 * nur noch "statt X" und der Modulname, ohne die Beschreibung, die in der
 * README-Tabelle rechts steht (auf der Seite steht sie im Modulkatalog weiter
 * unten). Gekoppelt bleibt, was beide Flaechen gemeinsam zeigen: dieselben
 * Paare, woertlich, in derselben Reihenfolge und Zahl - englisch gegen
 * README.md, und die deutschen Modulnamen gegen README.de.md (die linke
 * Spalte steht dort im Dativ, "mit einer ...", und ist deshalb nicht woertlich
 * vergleichbar). Die README wurde dafuer auf dieselben sechs Paare gekuerzt;
 * dass die Beschreibung rechts DORT bleibt, ist gewollt.
 */
function readmeSwapRows(file = 'README.md') {
  const readme = readFileSync(resolve(ROOT, file), 'utf8');
  return readme.split('\n')
    .map((l) => l.match(/^\| (.+?) \| \*\*(.+?)\*\* - (.+?) \|$/))
    .filter(Boolean)
    .map((m) => [decode(m[1]).trim(), decode(m[2]).trim()]);
}

/** Dieselben Paare aus einem Woerterbuch von index.html: [von, Modulname]. */
function pageSwapRows(html, lang = 'en') {
  const block = dictBlock(html, lang);
  const rows = [];
  for (let i = 1; ; i++) {
    const a = block.match(new RegExp(`\\bswap_${i}_a:'((?:[^'\\\\]|\\\\.)*)'`));
    const b = block.match(new RegExp(`\\bswap_${i}_b:'<b>(.*?)</b>((?:[^'\\\\]|\\\\.)*)'`));
    if (!a || !b) break;
    rows.push([decode(a[1]).trim(), decode(b[1]).trim(), b[2]]);
  }
  return rows;
}

/** Abweichungen zwischen Band und README-Tabellen, als lesbare Zeilen. */
function swapFindings(html, readmeEn = readmeSwapRows('README.md'), readmeDe = readmeSwapRows('README.de.md')) {
  const found = [];
  const en = pageSwapRows(html, 'en');
  const de = pageSwapRows(html, 'de');
  if (en.length !== readmeEn.length) found.push(`Seite ${en.length} Paare, README.md ${readmeEn.length} Zeilen`);
  if (de.length !== en.length) found.push(`T.de ${de.length} Paare, T.en ${en.length}`);
  en.forEach((row, i) => {
    if (row[2]) found.push(`swap_${i + 1}_b (en) traegt wieder eine Beschreibung: "${row[2]}"`);
    const r = readmeEn[i];
    if (!r || row[0] !== r[0] || row[1] !== r[1]) found.push(`Zeile ${i + 1} (en): Seite ${JSON.stringify(row.slice(0, 2))}, README ${JSON.stringify(r)}`);
  });
  de.forEach((row, i) => {
    if (row[2]) found.push(`swap_${i + 1}_b (de) traegt wieder eine Beschreibung: "${row[2]}"`);
    const r = readmeDe[i];
    if (!r || row[1] !== r[1]) found.push(`Zeile ${i + 1} (de): Modul "${row[1]}", README.de.md "${r?.[1]}"`);
  });
  return found;
}

test('die Substitutionspaare stimmen woertlich mit den README-Tabellen ueberein', () => {
  const readme = readmeSwapRows();
  assert.ok(readme.length >= 5, `README-Tabelle nicht gefunden oder zu kurz (${readme.length} Zeilen)`);
  assert.deepEqual(swapFindings(read('index.html')), [],
    'Band und README sind handgepflegt - wer eine Seite aendert, aendert die andere mit.');
});

test('der Substitutions-Guard erkennt den Schaden, gegen den er gebaut ist', () => {
  const html = read('index.html');
  // Die alte Zehnzeilen-README gegen das neue Band: Zahl und Paare weichen ab.
  const longReadme = [...readmeSwapRows(), ['a pantry & expiry tracker', 'Pantry']];
  assert.match(swapFindings(html, longReadme).join('\n'), /Seite \d+ Paare, README\.md \d+ Zeilen/);
  // Ein Paar driftet nur auf der Seite.
  const drift = html.replace("swap_2_a:'a family calendar app'", "swap_2_a:'a shared calendar subscription'");
  assert.notEqual(drift, html, 'Vorbedingung: swap_2_a steht so im Woerterbuch');
  assert.match(swapFindings(drift).join('\n'), /Zeile 2 \(en\)/);
  // Die Beschreibung kehrt zurueck, oder ein deutscher Modulname weicht ab.
  const desc = html.replace("swap_1_b:'<b>Tasks</b>'", "swap_1_b:'<b>Tasks</b> - Kanban, deadlines'");
  assert.match(swapFindings(desc).join('\n'), /swap_1_b \(en\) traegt wieder eine Beschreibung/);
  const deName = html.replace("swap_4_b:'<b>Einkauf</b>'", "swap_4_b:'<b>Einkaufen</b>'");
  assert.notEqual(deName, html, 'Vorbedingung: swap_4_b (de) steht so im Woerterbuch');
  assert.match(swapFindings(deName).join('\n'), /Zeile 4 \(de\)/);
});

// ── (3) Die Seite zeigt die Module der README, ohne sie zu zaehlen ───────────

/**
 * Was die Seite als Modul zeigt: die Feature-Karten (Name im Kicker `f_*_k`)
 * und die kompakten Eintraege (`m_*_t`), jeweils mit dem englischen Namen.
 *
 * Bis Runde 2 zaehlte der Guard nur Klassen (feat-row + mod-card == Proof).
 * Seit Notizen und Kontakte in ihren Menuegruppen stehen (Planen, Menschen),
 * zeigt die Seite 21 Eintraege fuer 20 README-Zeilen: "Notes & Contacts" ist
 * dort EINE Zeile. Der Guard vergleicht deshalb Namen statt Klassen - jede
 * README-Zeile muss auf der Seite stehen, und eine Zeile "A & B" darf als
 * zwei Eintraege A und B erscheinen, aber nur als beide zusammen.
 */
function pageModuleNames(html) {
  const body = stripComments(html);
  const from = body.indexOf('id="modGrid"');
  const to = body.indexOf('id="modToggle"', from);
  const en = dictBlock(html, 'en');
  const grid = body.slice(from, to);
  const keys = [
    ...[...grid.matchAll(/class="feat-row[\s\S]*?data-t="(f_[a-z]+_k)"/g)].map((m) => m[1]),
    ...[...grid.matchAll(/class="mod-card[\s\S]*?data-t="(m_[a-z]+_t)"/g)].map((m) => m[1]),
  ];
  return keys.map((k) => stripTags(unescapeJs(dictValue(en, k) || k)));
}

/** Die Modulnamen der README-Tabelle (`| **Name** | ... |`), aus dem Modulabschnitt. */
function readmeModuleNames(file = 'README.md') {
  const sections = readFileSync(resolve(ROOT, file), 'utf8').split(/^## /m).slice(1);
  const rows = sections
    .map((sec) => sec.split('\n').map((l) => l.match(/^\| \*\*(.+?)\*\* \| (.+?) \|$/)).filter(Boolean).map((m) => decode(m[1]).trim()))
    .sort((a, b) => b.length - a.length)[0] || [];
  return rows;
}

/** README-Zeilen, die die Seite nicht zeigt, und Seiteneintraege ohne README-Zeile. */
function moduleCoverage(pageNames, readmeNames) {
  const page = new Set(pageNames.map((n) => n.toLowerCase()));
  const used = new Set();
  const missing = [];
  for (const name of readmeNames) {
    const low = name.toLowerCase();
    if (page.has(low)) { used.add(low); continue; }
    const parts = low.split(' & ');
    if (parts.length === 2 && parts.every((p) => page.has(p))) { parts.forEach((p) => used.add(p)); continue; }
    missing.push(name);
  }
  const extra = [...page].filter((n) => !used.has(n));
  return { missing, extra };
}

test('die Seite zeigt genau die Module der README-Modultabelle', () => {
  const html = read('index.html');
  const names = pageModuleNames(html);
  assert.ok(names.length >= 15, `nur ${names.length} Moduleintraege gefunden - Extraktor gebrochen?`);
  const { missing, extra } = moduleCoverage(names, readmeModuleNames());
  assert.deepEqual({ missing, extra }, { missing: [], extra: [] },
    'Seite und README-Modultabelle zeigen verschiedene Module (eine Zeile "A & B" darf als A und B erscheinen).');
});

test('der Modulzahl-Guard erkennt den Schaden, gegen den er gebaut ist', () => {
  const readme = readmeModuleNames();
  assert.ok(readme.includes('Notes & Contacts'), 'Vorbedingung: die README fuehrt Notizen und Kontakte als eine Zeile');
  const page = pageModuleNames(read('index.html'));
  // Nur eine Haelfte der geteilten Zeile: die Kontakte fehlen.
  const half = moduleCoverage(page.filter((n) => n !== 'Contacts'), readme);
  assert.deepEqual([half.missing, half.extra], [['Notes & Contacts'], ['notes']]);
  // Ein Eintrag ohne README-Zeile, und eine README-Zeile ohne Eintrag.
  const odd = moduleCoverage([...page.filter((n) => n !== 'Backup'), 'Photos'], readme);
  assert.deepEqual([odd.missing, odd.extra], [['Backup'], ['photos']]);
});

/**
 * Jede Modulzahl in Ziffern auf der Homepage: im Markup (Text und Attribute, also auch
 * description und og:*) und in beiden Woerterbuechern.
 *
 * Eine Modulzahl steht nur in der README, wo `test-readme-consistency.js` sie gegen die
 * Tabelle haelt. Die Proof-Leiste nannte "20 modules" ueber 21 Kacheln: beides richtig
 * gezaehlt ("Notes & Contacts" ist in der README EINE Zeile), nebeneinander aber falsch.
 * Zahlwoerter faengt der Guard darunter. Kommentare zaehlen nicht.
 * @param {string} html
 */
function moduleCountClaims(html) {
  const page = stripComments(html);
  // Ziffer und Wort duerfen in verschiedenen Elementen stehen (`<b>20</b> <span>modules`).
  const texts = [page, stripTags(page), ...['en', 'de'].flatMap((lang) => dictEntries(dictBlock(html, lang)).map(([, text]) => text))];
  return [...new Set(texts.flatMap((text) => [...text.matchAll(/(?<![\w.])\d+\+?[\s-]+(?:modules?|Modulen?)(?!\p{L})/giu)].map((m) => m[0].replace(/\s+/g, ' '))))];
}

test('die Homepage nennt keine Modulzahl', () => {
  assert.deepEqual(moduleCountClaims(read('index.html')), [],
    'Eine Modulzahl steht nur in der README; die Homepage zeigt die Module, statt sie zu zaehlen.');
});

test('der Guard gegen Modulzahlen erkennt den Schaden, gegen den er gebaut ist', () => {
  const html = read('index.html');
  const damage = [
    // Der Stand vor dem Streichen: Ziffer und Wort in zwei Elementen.
    ['<div class="proof">', '<div class="proof"><span class="pi"><b>20</b> <span data-t="proof_modules">modules</span></span>', '20 modules'],
    // Metadaten und beide Woerterbuecher.
    ['<meta name="description" content="', '<meta name="description" content="21 modules. ', '21 modules'],
    ["proof_langs:'Sprachen'", "proof_langs:'Sprachen', x_y:'Alle 21 Module dabei'", '21 Module'],
    ["proof_langs:'languages'", "proof_langs:'languages', x_y:'All 21 modules included'", '21 modules'],
  ];
  for (const [from, to, found] of damage) {
    const broken = html.replace(from, to);
    assert.notEqual(broken, html, `Vorbedingung: ${from} steht auf der Seite`);
    assert.deepEqual(moduleCountClaims(broken), [found]);
  }
});

/**
 * Ausgeschriebene Zahlwoerter stehen nur dort, wo sie gezaehlt werden.
 *
 * Frueher hielt dieser Guard EIN Zahlwort fest: "the other sixteen" ueber den
 * Modulkarten, gegen die Kartenzahl. Gehalten hat er den Absatz, aber nicht die
 * Nachbarn - "twenty separate apps" und "twenty separate tabs" standen daneben
 * ungeprueft, und "turn on what fits" galt fuer vier der sechzehn Karten gar
 * nicht (Familie, Erinnerungen, API, Backup sind nicht abschaltbar). Seit der
 * Critique vom 2026-09-29 nennt der Absatz keine Zahl mehr, und eine Modulzahl in
 * Ziffern steht auf der ganzen Seite nicht (Guard darueber).
 *
 * Die Regel ist deshalb jetzt allgemein: ein Zahlwort in einem Woerterbuchwert
 * ist nur erlaubt, wo diese Suite die Zahl nachzaehlt. Jede andere Fundstelle
 * ist eine Zahl, die niemand haelt, und faellt hier auf. Der Markup-Fallback
 * braucht keine eigene Pruefung: er ist ueber Kopplung (6) an T.en gebunden.
 *
 * Seit Runde 2 (2026-09-29) nennt KEIN Titel mehr eine Zahl: "Ten apps, one
 * place." wurde mit dem Band "Many apps", und "The three questions" stand
 * noch da, als die vierte Frage kam - genau die Drift, gegen die dieser Guard
 * steht, nur mit einem Zahlwort unterhalb seiner Liste. Die gezaehlten
 * Schluessel pruefen deshalb zusaetzlich die kleinen Zahlwoerter (zwei bis
 * neun): nennen swap_* oder long_title wieder eine Zahl, muss es die gezaehlte
 * sein. Fuer alle anderen Werte bleiben die kleinen frei ("two values",
 * "Two-way sync" zaehlen nichts).
 */
const NUMBER_WORDS = {
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
  seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20,
  zehn: 10, zehnmal: 10, elf: 11, zwoelf: 12, zwölf: 12, dreizehn: 13, vierzehn: 14, fuenfzehn: 15,
  fünfzehn: 15, sechzehn: 16, siebzehn: 17, achtzehn: 18, neunzehn: 19, zwanzig: 20,
};

/** Kleine Zahlwoerter - nur an gezaehlten Schluesseln geprueft (siehe oben). */
const SMALL_NUMBER_WORDS = {
  two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  zwei: 2, drei: 3, vier: 4, fünf: 5, fuenf: 5, sechs: 6, sieben: 7, acht: 8, neun: 9,
};

/** Alle Woerterbuchwerte eines Blocks als [Schluessel, Text], beide Quotierungen. */
function dictEntries(block) {
  return [...block.matchAll(/(?:^|[{,]\s*)\s*([a-z][a-z0-9_]*)\s*:\s*(['"])((?:(?!\2)[^\\]|\\.)*)\2/gm)]
    .map((m) => [m[1], stripTags(unescapeJs(m[3]))]);
}

/** Jede Zahlwort-Fundstelle eines Blocks, als { key, word, value }. */
function numberWordClaims(block, counted = {}) {
  const claims = [];
  for (const [key, text] of dictEntries(block)) {
    const words = key in counted ? { ...NUMBER_WORDS, ...SMALL_NUMBER_WORDS } : NUMBER_WORDS;
    for (const [word, value] of Object.entries(words)) {
      // \b kennt kein ü/ö: die Grenze deshalb ueber Unicode-Buchstaben selbst.
      if (new RegExp(`(?<!\\p{L})${word}(?!\\p{L})`, 'iu').test(text)) claims.push({ key, word, value });
    }
  }
  return claims;
}

/** Schluessel, deren Zahlwort gezaehlt wird, und die Zahl, die sie nennen muessen. */
function countedKeys(html) {
  const swapRows = pageSwapRows(html).length;
  const questions = (stripComments(html).match(/<dt data-t="long_q\d+"/g) || []).length;
  return { swap_title: swapRows, swap_desc: swapRows, long_title: questions };
}

function unheldNumbers(html, block) {
  const counted = countedKeys(html);
  return numberWordClaims(block, counted)
    .filter(({ key, value }) => counted[key] !== value)
    .map(({ key, word }) => `${key}: "${word}"` + (key in counted ? ` (gezaehlt: ${counted[key]})` : ' (von nichts gehalten)'));
}

test('ein Zahlwort steht nur dort, wo die Suite es nachzaehlt', () => {
  const html = read('index.html');
  const counted = countedKeys(html);
  assert.equal(counted.swap_title, 6, 'Vorbedingung: das Band hat sechs Paare');
  assert.equal(counted.long_title, 8, 'Vorbedingung: die Longevity-Sektion stellt acht Fragen');
  for (const lang of ['en', 'de']) {
    const block = dictBlock(html, lang);
    assert.ok(block, `${lang}-Woerterbuch nicht gefunden`);
    // Der Extraktor muss das ganze Woerterbuch sehen, samt der gezaehlten
    // Schluessel - sonst prueft der Guard still einen Ausschnitt.
    const keys = dictEntries(block).map(([k]) => k);
    assert.ok(keys.length >= 200, `nur ${keys.length} Woerterbuchwerte (${lang}) gelesen - Extraktor gebrochen?`);
    for (const k of Object.keys(counted)) assert.ok(keys.includes(k), `${k} (${lang}) fehlt im Woerterbuch`);
    assert.deepEqual(unheldNumbers(html, block), [],
      `Zahlwoerter im ${lang}-Woerterbuch, die keiner Zaehlung entsprechen.`);
  }
});

test('der Zahlwort-Guard erkennt den Schaden, gegen den er gebaut ist', () => {
  const html = read('index.html');
  const { swap_title: pairs, long_title: questions } = countedKeys(html);
  // Der Anlassfall ("dreizehn" ueber vierzehn Karten) und der Stand vor der
  // Critique vom 2026-09-29 - beide muessen anschlagen.
  const damaged = [
    "more_desc:'The other thirteen, each one independent.',",
    "ho_desc:'This is the part twenty separate apps cannot do.',",
  ].join('\n');
  assert.deepEqual(unheldNumbers(html, damaged).sort(), [
    'ho_desc: "twenty" (von nichts gehalten)',
    'more_desc: "thirteen" (von nichts gehalten)',
  ], 'freie Zahlwoerter muessen gemeldet werden');
  // Der Stand vor Runde 2 gegen die heutige Seite: zehn Zeilen im Titel, drei Fragen.
  assert.deepEqual(unheldNumbers(html, "swap_title:'Ten apps, <em>one place.</em>',"),
    [`swap_title: "ten" (gezaehlt: ${pairs})`]);
  assert.deepEqual(unheldNumbers(html, "long_title:'The three questions worth asking first',"),
    [`long_title: "three" (gezaehlt: ${questions})`]);
  assert.deepEqual(unheldNumbers(html, "long_title:'Die drei Fragen, die man vorher stellen sollte',"),
    [`long_title: "drei" (gezaehlt: ${questions})`]);
  // Die richtige Zahl ist erlaubt, und ausserhalb der gezaehlten Schluessel
  // bleiben kleine Zahlwoerter frei.
  assert.deepEqual(unheldNumbers(html, "long_title:'The eight questions worth asking first',"), []);
  // Der Stand vor den Fragen 5-8 (2026-10-25): "four" waere jetzt falsch.
  assert.deepEqual(unheldNumbers(html, "long_title:'Die vier Fragen, die man vorher stellen sollte',"),
    [`long_title: "vier" (gezaehlt: ${questions})`]);
  assert.deepEqual(unheldNumbers(html, "swap_desc:'Six apps, six accounts.',"), []);
  assert.deepEqual(unheldNumbers(html, "qs_c2:'# two values: one for each secret',"), []);
  // Umlaut-Grenze: "zwölf" und "fünfzehn" werden gefunden, "Elfenbein" nicht.
  assert.deepEqual(numberWordClaims("a:'zwölf Tabs', b:'Elfenbein', c:'fünfzehn'").map((c) => c.key).sort(), ['a', 'c']);
});

// ── (3c) OpenAPI-Version == was der Server ausliefert ────────────────────────

/**
 * "OpenAPI 3.0" stand auf der Homepage, in beiden READMEs und in SPEC.md, waehrend
 * `server/openapi.js` seit langem `openapi: '3.1.0'` ausliefert. Eine
 * Versionsnummer in einem Werbetext veraltet still - sie gehoert an den Code.
 */
function servedOpenApiVersion() {
  const src = readFileSync(resolve(ROOT, 'server/openapi.js'), 'utf8');
  const m = src.match(/\bopenapi:\s*'(\d+)\.(\d+)\.\d+'/);
  assert.ok(m, 'server/openapi.js: openapi-Version nicht gefunden - Muster veraltet?');
  return `${m[1]}.${m[2]}`;
}

function claimedOpenApiVersions(text) {
  return [...text.matchAll(/OpenAPI[\s-](\d+\.\d+)/g)].map((m) => m[1]);
}

test('jede genannte OpenAPI-Version ist die, die der Server ausliefert', () => {
  const served = servedOpenApiVersion();
  const sources = {
    'docs/index.html': read('index.html'),
    'README.md': readFileSync(resolve(ROOT, 'README.md'), 'utf8'),
    'README.de.md': readFileSync(resolve(ROOT, 'README.de.md'), 'utf8'),
    'docs/SPEC.md': read('SPEC.md'),
  };
  const claims = claimedOpenApiVersions(sources['docs/index.html']);
  assert.ok(claims.length >= 3, `nur ${claims.length} OpenAPI-Angaben in index.html - Muster veraltet?`);
  const wrong = Object.entries(sources).flatMap(([file, text]) =>
    claimedOpenApiVersions(text).filter((v) => v !== served).map((v) => `${file}: OpenAPI ${v}`));
  assert.deepEqual(wrong, [], `server/openapi.js liefert OpenAPI ${served}.`);
  // Gegenprobe: beide Schreibweisen des Altstands werden erkannt.
  assert.deepEqual(claimedOpenApiVersions('an OpenAPI 3.0 spec, eine OpenAPI-3.0-Spezifikation'), ['3.0', '3.0']);
});

// ── (3d) Die Outbound-Liste der Seite nennt, was die README nennt ─────────────

/**
 * Die README fuehrte die Dienste, die sich erst nach dem Einschalten verbinden,
 * vollstaendig; die Homepage nannte fuenf davon (Wetter, Feiertage, Kalender-
 * Sync, Push, Cloud-Backup) und liess Wechselkurse, Kontakte-Sync, Rezept-
 * Spiegel, Immich, Paperless/Papra und die Benachrichtigungskanaele weg - auf
 * der Seite, deren staerkstes Argument ist, dass nichts ungefragt nach aussen
 * geht. Die README ist hier die Quelle; die Seite muss jeden Eintrag nennen.
 *
 * Seit der Re-Critique vom 2026-10-24 ist die README-Zeile eine Unterliste
 * (nutzen / Betreiber schaltet ein / einschalten) statt eines Satzes mit 125
 * Woertern; die zuschaltbaren Verbindungen stehen im letzten Unterpunkt.
 */
const OUTBOUND = {
  en: { readme: 'README.md', bullet: /^- \*\*Outbound\*\* - (.+(?:\n {2}- .+)*)/m, list: /^ {2}- \*\*Once you switch them on\*\* - (.+?)\.?$/m, base: 'one update check against the GitHub releases API' },
  de: { readme: 'README.de.md', bullet: /^- \*\*Nach außen\*\* - (.+(?:\n {2}- .+)*)/m, list: /^ {2}- \*\*Sobald ihr sie einschaltet\*\* - (.+?)\.?$/m, base: 'eine Update-Abfrage an die GitHub-Releases-API' },
};

function outboundItems(lang, md) {
  const spec = OUTBOUND[lang];
  const bullet = md.match(spec.bullet)?.[1];
  assert.ok(bullet, `${spec.readme}: Outbound-Zeile nicht gefunden - Muster veraltet?`);
  const list = bullet.match(spec.list)?.[1];
  assert.ok(list, `${spec.readme}: Liste der zuschaltbaren Verbindungen nicht gefunden`);
  return list.split(', ').map((s) => s.trim()).filter(Boolean);
}

function missingOutbound(items, siteText) {
  const norm = (s) => s.replace(/[’‘]/g, "'").toLowerCase();
  return items.filter((item) => !norm(siteText).includes(norm(item)));
}

/**
 * Seit 2026-09-29 steht die Angabe in ZWEI Werten: `tb_out_v` ist der immer
 * sichtbare Satz (ab Werk nur die Versionspruefung), `tb_out_list` die
 * vollstaendige Liste hinter einem <details> - der dichteste Absatz vor dem
 * Seitenende war sonst die letzte Emotion vor dem Schluss-CTA. Geprueft wird
 * deshalb die Liste gegen die README UND, schaerfer als vorher, dass die
 * Versionspruefung im SICHTBAREN Teil steht: die Grundaussage darf nicht mit
 * hinter die Klappe rutschen.
 */
for (const lang of ['en', 'de']) {
  test(`index.html (${lang}): die Outbound-Angabe nennt jede Verbindung der README`, () => {
    const items = outboundItems(lang, readFileSync(resolve(ROOT, OUTBOUND[lang].readme), 'utf8'));
    assert.ok(items.length >= 8, `nur ${items.length} Eintraege in der README-Liste - Muster veraltet?`);
    const block = dictBlock(read('index.html'), lang);
    const lead = dictValue(block, 'tb_out_v');
    const list = dictValue(block, 'tb_out_list');
    assert.ok(lead, `tb_out_v fehlt im ${lang}-Woerterbuch`);
    assert.ok(list, `tb_out_list fehlt im ${lang}-Woerterbuch`);
    assert.ok(stripTags(unescapeJs(lead)).includes(OUTBOUND[lang].base),
      `tb_out_v (${lang}) nennt die Versionspruefung nicht mehr im sichtbaren Satz`);
    assert.deepEqual(missingOutbound(items, stripTags(unescapeJs(list))), [],
      `tb_out_list (${lang}) verschweigt Verbindungen, die ${OUTBOUND[lang].readme} nennt.`);
  });
}

test('der Outbound-Guard erkennt den Schaden, gegen den er gebaut ist', () => {
  // Der Stand vor der Critique vom 2026-09-29, woertlich.
  const old = 'and weather, holidays, calendar sync, push and cloud backup connect once you switch them on.';
  const items = outboundItems('en', readFileSync(resolve(ROOT, 'README.md'), 'utf8'));
  const missing = missingOutbound(items, old);
  assert.ok(missing.includes('exchange rates') && missing.includes('Immich'),
    `der Altstand muss als unvollstaendig auffallen, gemeldet: ${missing.join(', ')}`);
});

// ── (4) WebP-Ableitungen je referenzierter Aufnahme ──────────────────────────

/** Sprachordner unter docs/screenshots/ - am Namen erkannt, nicht am Inhalt. */
function localeDirs() {
  return ['', ...readdirSync(SHOTS, { withFileTypes: true })
    .filter((e) => e.isDirectory() && /^[a-z]{2}(-[a-z]{2})?$/.test(e.name))
    .map((e) => e.name)];
}

test('jede referenzierte Aufnahme hat beide WebP-Ableitungen in allen Sprachordnern', () => {
  // Desktopaufnahmen im grossen Slot (`data-shot-profile="lead"` am <img>,
  // Profil `web-lead` in scripts/build-screenshot-webp.mjs) brauchen dazu die
  // dritte Stufe @2400.webp (S10) - gelesen je <img>, wie das Build-Skript.
  const bases = new Map();
  for (const page of PAGES) {
    for (const tag of read(page).matchAll(/<img\b[^>]*>/g)) {
      const lead = /data-shot-profile="lead"/.test(tag[0]);
      for (const m of tag[0].matchAll(/(?:src|data-light|data-dark|data-light-m|data-dark-m)="screenshots\/([^"]+\.png)"/g)) {
        const webLead = lead && !/-mobile\.png$/.test(m[1]);
        bases.set(m[1], bases.get(m[1]) || webLead);
      }
    }
  }
  assert.ok(bases.size > 0, 'keine referenzierten Screenshots gefunden - Regex veraltet?');
  assert.ok([...bases.values()].some(Boolean), 'keine Desktopaufnahme im grossen Slot gefunden - Profil veraltet?');

  const missing = [];
  for (const [base, webLead] of bases) {
    for (const dir of localeDirs()) {
      for (const suffix of webLead ? ['.webp', '@1x.webp', '@2400.webp'] : ['.webp', '@1x.webp']) {
        const rel = (dir ? `${dir}/` : '') + base.replace(/\.png$/, suffix);
        if (!existsSync(resolve(SHOTS, rel))) missing.push(`screenshots/${rel}`);
      }
    }
  }
  assert.deepEqual(missing, [],
    'Fehlende WebP-Ableitungen. onerror faengt nur FEHLENDE Dateien ab, der Fallback landet also ' +
    'still auf dem 5-10x groesseren PNG:\n  ' + missing.join('\n  '));
});

// ── (5) Woerterbuecher vollstaendig und deckungsgleich ───────────────────────

/**
 * Schlüssel eines Blocks.
 *
 * Verlangt `key:'` oder `key:"` direkt hinter Zeilenanfang, Komma oder Klammer.
 * Ohne diese Verankerung liest das Muster Wörter INNERHALB von Werten als
 * Schlüssel (ein Satzteil wie "own: " in einem Fließtext) und meldet dann
 * Phantom-Einträge.
 */
function dictKeys(block) {
  return new Set([...block.matchAll(/(?:^|[{,]\s*)\s*([a-z][a-z0-9_]*)\s*:\s*['"]/gm)].map((m) => m[1]));
}

/**
 * Alle über `data-t`/`data-alt-t`/`data-t-aria` verlangten Schlüssel im Markup.
 *
 * Skripte werden herausgeschnitten, nicht das Dokument an der Woerterbuch-
 * Definition abgeschnitten. Bis 2026-09-29 galt "alles vor `var T =`" als
 * Markup - richtig, solange das Woerterbuch am Dateiende stand. Seit es in
 * index.html hinter der Proof-Leiste steht (fruehe Uebersetzung gegen den
 * Sprung beim Sprachtausch), haette derselbe Schnitt jeden Schluessel danach -
 * Galerie bis Fusszeile - ungeprueft gelassen, und die Suite blieb dabei gruen.
 */
function usedKeys(html) {
  const body = html.replace(/<script\b[^>]*>[\s\S]*?<\/script\b[^>]*>/gi, ' ');
  const keys = new Set();
  for (const attr of ['data-t', 'data-alt-t', 'data-t-aria']) {
    for (const m of body.matchAll(new RegExp(`${attr}="([^"]+)"`, 'g'))) keys.add(m[1]);
  }
  return keys;
}

/* ---------------------------------------------------------------------------
 * (7) Die beiden Rechtsseiten sind ein Zwillingspaar.
 *
 * `privacy.html` ist die englische Fassung von `datenschutz.html` und als Kopie
 * entstanden. Eine Kopie erbt das CSS zuverlaessig und das MARKUP nicht: die
 * englische Seite kam mit den `.toc`-Klassen-losen Zwillingen ihrer eigenen
 * Regeln auf die Welt, wodurch der gesamte Inhaltsverzeichnis-Block in
 * `privacy.html:224-234` tot war - Kartenflaeche, Rahmen, Zweispalten-Raster und
 * `min-height: 44px` auf 13 Links, die daraufhin 18px hoch waren. Die
 * BEGRUENDUNG des Fixes war mitkopiert und stand als Kommentar ueber totem CSS.
 *
 * Geprueft wird auf der Ebene STRUKTUR, nicht Text: gleiche Klassenmenge im
 * Rumpf und gleiche Kopf-Folge. Beides ist sprachunabhaengig und faengt genau
 * die Kopier-Luecke, die der Anlass war - ein Textvergleich koennte das
 * grundsaetzlich nicht, weil die Seiten verschiedene Sprachen sprechen sollen.
 * ------------------------------------------------------------------------- */

const TWINS = ['datenschutz.html', 'privacy.html'];

/** Alle im Rumpf verwendeten CSS-Klassen (der Kopf traegt die Regeln, nicht die Nutzung). */
function markupClasses(html) {
  const body = html.split(/<\/head>/)[1] || html;
  return new Set([...body.matchAll(/class="([^"]+)"/g)].flatMap((m) => m[1].trim().split(/\s+/)));
}

/** Die Kopf-Folge in Dokumentreihenfolge, z.B. ['h1','h2','h2','h3']. */
function headingShape(html) {
  const body = html.split(/<\/head>/)[1] || html;
  return [...body.matchAll(/<(h[1-6])\b/g)].map((m) => m[1]);
}

test('die beiden Rechtsseiten benutzen dieselben Klassen', () => {
  const [de, en] = TWINS.map((p) => markupClasses(read(p)));
  assert.ok(de.size > 10, `nur ${de.size} Klassen gefunden - Regex veraltet?`);

  const onlyDe = [...de].filter((c) => !en.has(c)).sort();
  const onlyEn = [...en].filter((c) => !de.has(c)).sort();
  assert.deepEqual([onlyDe, onlyEn], [[], []],
    `Klassen nur auf einer der beiden Rechtsseiten - die Regeln der anderen laufen ins Leere.\n`
    + `  nur datenschutz.html: ${onlyDe.join(', ') || '-'}\n  nur privacy.html: ${onlyEn.join(', ') || '-'}`);
});

test('die beiden Rechtsseiten haben dieselbe Abschnittsstruktur', () => {
  const [de, en] = TWINS.map((p) => headingShape(read(p)));
  assert.ok(de.length > 5, `nur ${de.length} Ueberschriften gefunden - Regex veraltet?`);
  assert.deepEqual(en, de,
    `Kopf-Folge der Rechtsseiten unterschiedlich - eine Fassung fuehrt einen Abschnitt, den die andere nicht hat.\n`
    + `  datenschutz.html: ${de.join(' ')}\n  privacy.html    : ${en.join(' ')}`);
});

test('der Zwillings-Guard erkennt den Schaden, gegen den er gebaut ist', () => {
  // Der Anlassfall: dieselbe Struktur, aber die Klassen fehlen auf einer Seite.
  const withClasses = '</head><nav class="toc"><p class="toc-title">x</p><ol class="toc-list"></ol></nav>';
  const without = '</head><nav><h2>x</h2><ol></ol></nav>';
  const a = markupClasses(withClasses);
  const b = markupClasses(without);
  assert.notDeepEqual([...a].sort(), [...b].sort(),
    'der Klassen-Guard sieht die fehlenden toc-Klassen nicht');
  assert.notDeepEqual(headingShape(without), headingShape(withClasses),
    'der Struktur-Guard sieht den zusaetzlichen Kopf nicht');
});

/* ---------------------------------------------------------------------------
 * (6) Der Markup-Fallback sagt dasselbe wie der englische Woerterbucheintrag.
 *
 * Der Text im Markup ist NICHT nur Platzhalter: er ist das, was ein Besucher
 * ohne JavaScript zu sehen bekommt - also ausgerechnet der Teil des Publikums,
 * das eine selbstgehostete, telemetriefreie App sucht. Kopplung (5) prueft, dass
 * jeder Schluessel EXISTIERT; dass sein Fallback noch dasselbe SAGT, prueft sie
 * nicht.
 *
 * Der Anlass war kein Schoenheitsfehler. v2.15.0 hat drei falsche Zusagen in den
 * Woerterbuechern korrigiert und das Markup stehen lassen; danach sagte die Seite
 * mit JavaScript "One update check against the GitHub releases API" und ohne
 * JavaScript "Nothing until you configure it." Zwei Antworten auf dieselbe Frage,
 * und die falsche stand fuer den misstrauischsten Leser.
 *
 * Verglichen wird der TEXT, nicht das Markup: der Fallback darf sein `<b>` anders
 * setzen als der Woerterbuchwert. Was er nicht darf, ist etwas anderes behaupten.
 * ------------------------------------------------------------------------- */

/**
 * Alle `<tag data-t="key">…</tag>`-Paare einer Seite, als [key, Innentext].
 *
 * Skripte werden herausgeschnitten, wie in `usedKeys`. Bis Runde 2 (2026-09-29)
 * galt hier "alles vor `var T =`" als Markup - und seit das Woerterbuch in
 * index.html hinter der Proof-Leiste steht (Schritt 5), verglich dieser Guard
 * nur noch Hero und Proof-Leiste: 23 Knoten von 220, Galerie bis Fusszeile
 * ungeprueft, und die Mindestzahl (> 20) hielt ihn gruen. Sie steht deshalb
 * jetzt je Seite (FALLBACK_FLOOR). Der Schnitt am
 * Woerterbuch bleibt als zweite Stufe fuer Vorlagen ohne <script>.
 */
function fallbackNodes(html) {
  const body = html.replace(/<script\b[^>]*>[\s\S]*?<\/script\b[^>]*>/gi, ' ')
    .split(/\n\s*(?:var |const )?(?:DICT|T)\s*=/)[0];
  return [...body.matchAll(/<(\w+)[^>]*\sdata-t="([\w-]+)"[^>]*>([\s\S]*?)<\/\1>/g)]
    .map((m) => [m[2], stripTags(m[3])]);
}

/** Der englische Woerterbuchwert als reiner Text, Escapes und Markup aufgeloest. */
function englishText(block, key) {
  const raw = dictValue(block, key);
  return raw === null ? null : stripTags(unescapeJs(raw));
}

/** Mindestzahl gepruefter Knoten je Seite - gemessen 212 (index) und 230 (install), 2026-09-29. */
const FALLBACK_FLOOR = { 'index.html': 150, 'install.html': 160 };

for (const page of ['index.html', 'install.html']) {
  test(`${page}: der Markup-Fallback sagt dasselbe wie das englische Woerterbuch`, () => {
    const html = read(page);
    const en = dictBlock(html, 'en');
    assert.ok(en, 'en-Woerterbuch nicht gefunden');

    const nodes = fallbackNodes(html);
    assert.ok(nodes.length >= FALLBACK_FLOOR[page],
      `nur ${nodes.length} data-t-Knoten gefunden (Boden ${FALLBACK_FLOOR[page]}) - Regex veraltet oder Seite abgeschnitten?`);

    const drift = [];
    for (const [key, markup] of nodes) {
      const dict = englishText(en, key);
      if (dict === null || markup === dict) continue;
      drift.push(`${key}\n    Markup: ${markup}\n    T.en  : ${dict}`);
    }
    assert.deepEqual(drift, [],
      `Markup-Fallback und en-Woerterbuch sagen Verschiedenes (ohne JS steht der Markup-Text da):\n  ${drift.join('\n  ')}`);
  });
}

test('der Fallback-Guard erkennt den Schaden, gegen den er gebaut ist', () => {
  // Der Anlassfall im Original-Wortlaut, gegen ein Woerterbuch, das die
  // korrigierte Fassung fuehrt. Ohne diese Gegenprobe waere ein Guard, dessen
  // Regex ins Leere greift, gruen und blind.
  const damaged = [
    '<p data-t="tb_out_v">Nothing until you configure it.</p>',
    'const T = {',
    "  en: {",
    "tb_out_v:'One update check against the GitHub releases API, nothing else.',",
    '  },',
    '  de: {',
    "tb_out_v:'Eine Update-Abfrage an die GitHub-Releases-API, sonst nichts.',",
    '  }',
    '};',
  ].join('\n');

  const en = dictBlock(damaged, 'en');
  assert.ok(en, 'Testvorlage: en-Block muss auffindbar sein');
  const [[key, markup]] = fallbackNodes(damaged);
  assert.equal(key, 'tb_out_v');
  assert.notEqual(markup, englishText(en, key),
    'der Guard sieht den Drift nicht, gegen den er geschrieben wurde');
});

test('der Fallback-Guard sieht auch Markup HINTER einem fruehen Woerterbuch', () => {
  // Der Stand seit Schritt 5: das Woerterbuch steht als Skript mitten im Body.
  // Der Knoten dahinter muss geprueft werden - der alte Schnitt sah ihn nie.
  const html = [
    '<p data-t="hero_sub">Early.</p>',
    '<script>',
    '  var T = {',
    "    en: { hero_sub:'Early.', gal_title:'Your plans' },",
    "    de: { hero_sub:'Frueh.', gal_title:'Eure Plaene' }",
    '  };',
    '</script>',
    '<h2 data-t="gal_title">Something else entirely</h2>',
  ].join('\n');
  assert.deepEqual(fallbackNodes(html).map(([k]) => k), ['hero_sub', 'gal_title']);
  const oldCut = html.split(/\n\s*(?:var |const )?(?:DICT|T)\s*=/)[0];
  assert.equal([...oldCut.matchAll(/data-t="/g)].length, 1, 'Vorbedingung: der alte Schnitt endet vor gal_title');
});

test('der Fallback-Guard vergleicht Text, nicht Markup', () => {
  // Gegenrichtung: unterschiedliche Auszeichnung bei gleichem Text ist KEIN
  // Befund. Ohne diese Zusicherung waere die erste Fassung, die ein <b> im
  // Woerterbuch anders setzt als im Markup, ein Fehlalarm - und der naechste
  // Reflex waere, den Guard abzuschwaechen statt ihn zu praezisieren.
  const same = [
    '<dd data-t="long_a1"><b>Nothing changes.</b> It is MIT-licensed.</dd>',
    'const T = {',
    '  en: {',
    "long_a1:'<b>Nothing changes.</b> It is MIT-licensed.',",
    '  },',
    '  de: {',
    "long_a1:'<b>Nichts aendert sich.</b> Es ist MIT-lizenziert.',",
    '  }',
    '};',
  ].join('\n');

  const [[key, markup]] = fallbackNodes(same);
  assert.equal(markup, englishText(dictBlock(same, 'en'), key));
});

for (const page of ['index.html', 'install.html']) {
  test(`${page}: jeder benutzte Schluessel steht in beiden Woerterbuechern`, () => {
    const html = read(page);
    const used = usedKeys(html);
    assert.ok(used.size > 20, `nur ${used.size} data-t-Schluessel gefunden - Regex veraltet?`);

    for (const lang of ['en', 'de']) {
      const block = dictBlock(html, lang);
      assert.ok(block, `${lang}-Woerterbuch nicht gefunden`);
      const missing = [...used].filter((k) => !dictKeys(block).has(k)).sort();
      assert.deepEqual(missing, [],
        `Schluessel ohne Eintrag im ${lang}-Woerterbuch (rendert stumm den Markup-Fallback): ${missing.join(', ')}`);
    }
  });
}

// ── (6) Jede Sektion schliesst, was sie oeffnet ──────────────────────────────

/**
 * Kommentare, `<script>` und `<style>` werden MASKIERT statt entfernt: die
 * Zeilennummern in der Fehlermeldung sollen auf die echte Datei zeigen, und die
 * Woerterbuecher am Dateiende tragen Markup in Zeichenketten (`<code>`, `<a>`),
 * das sonst als Struktur mitzaehlte. Ein `</div>` IM Kommentar ueber
 * `.mod-shots` war genau die Falle, die beim Auffinden dieses Befunds zuerst
 * einen Fehlalarm erzeugt hat.
 */
function maskNonMarkup(html) {
  const blank = (m) => m.replace(/[^\n]/g, ' ');
  // Bis zum Fixpunkt: die Maskierung ist idempotent (sie zerstoert ihr eigenes
  // Muster), aber erst die Schleife belegt das auch fuer verschraenkte Faelle.
  // Der $-Ersatz danach frisst einen UNTERMINIERTEN Kommentar: den matcht die
  // COMMENT-Regex nie, und im Browser waere ab dort ohnehin alles Kommentar.
  // End-Tags duerfen Attribute tragen (</script bar> schliesst) - daher [^>]*.
  let out = html, prev;
  do {
    prev = out;
    out = out
      .replace(COMMENT, blank)
      .replace(/<!--[\s\S]*$/, blank)
      .replace(/<script\b[^>]*>[\s\S]*?<\/script\b[^>]*>/gi, blank)
      .replace(/<style\b[^>]*>[\s\S]*?<\/style\b[^>]*>/gi, blank);
  } while (out !== prev);
  return out;
}

const classOf = (tag) => (tag.match(/class="([^"]*)"/) || [])[1] || '(ohne class)';

/**
 * Prueft je Sektion, ob sie genau die `div`s schliesst, die sie oeffnet.
 *
 * Die gemeldete Zeile ist der Punkt, an dem die BILANZ REISST - nicht die
 * Fehlstelle. Das ist keine Nachlaessigkeit, sondern die Grenze der Methode:
 * ein ueberzaehliges `</div>` sieht an seiner eigenen Stelle voellig gueltig
 * aus, es schliesst nur das falsche Element. Beim echten Befund lag zwischen
 * beidem fast das ganze Modulraster (Fehler Z1119, Riss Z1210).
 *
 * Zur Fehlstelle fuehren die `groundings`: die Stellen, an denen die Sektion
 * auf ihre GRUNDTIEFE zurueckfaellt, also kein div mehr offen hat. Eine
 * gesunde Sektion tut das genau einmal, mit ihrem letzten Tag. Kommt es
 * frueher vor, ist genau dort ein `</div>` zu viel - beim echten Befund
 * schloss Z1119 das `.wrap` von Z1038, waehrend `.feat-grid` noch offen sein
 * musste. Eine simple Liste der letzten Schliessungen taugt dafuer NICHT: die
 * Fehlstelle lag 91 Zeilen und zwei Dutzend Modulkarten vor dem Riss.
 */
function sectionDivBalance(html) {
  const masked = maskNonMarkup(html);
  const lineAt = (i) => masked.slice(0, i).split('\n').length;
  const sections = [];
  const divs = [];
  const problems = [];

  for (const m of masked.matchAll(/<(\/?)(section|div)\b[^>]*>/gi)) {
    const closing = m[1] === '/';
    const tag = m[2].toLowerCase();
    const line = lineAt(m.index);

    if (tag === 'section') {
      if (closing) {
        const sec = sections.pop();
        if (!sec) continue;
        if (divs.length !== sec.divDepth) {
          problems.push({
            kind: 'balance', section: sec.cls, line: sec.line, end: line,
            delta: divs.length - sec.divDepth, groundings: sec.groundings,
          });
          while (divs.length > sec.divDepth) divs.pop();
        }
      } else {
        sections.push({ cls: classOf(m[0]), line, divDepth: divs.length, groundings: [] });
      }
      continue;
    }

    const sec = sections[sections.length - 1];
    if (!closing) { divs.push({ cls: classOf(m[0]), line }); continue; }

    if (sec && divs.length <= sec.divDepth) {
      problems.push({ kind: 'underflow', section: sec.cls, line, groundings: sec.groundings });
      continue;
    }
    const opened = divs.pop();
    // Nur die Rueckfaelle auf die Grundtiefe festhalten - siehe Kopfkommentar.
    if (sec && opened && divs.length === sec.divDepth) {
      sec.groundings.push(`Z${line} </div> schliesst .${opened.cls} von Z${opened.line}`);
    }
  }
  return problems;
}

const describeProblems = (problems) => problems.map((p) => {
  const head = p.kind === 'underflow'
    ? `  <section class="${p.section}">: in Z${p.line} schliesst ein </div> ueber die Sektionsgrenze hinaus`
    : `  <section class="${p.section}"> (Z${p.line}-${p.end}): Bilanz ${p.delta > 0 ? '+' : ''}${p.delta}` +
      ` (${p.delta > 0 ? `${p.delta} div nicht geschlossen` : `${-p.delta} div zu viel geschlossen`})`;
  // Der Riss steht oben, die Fehlstelle ist der erste ueberzaehlige Rueckfall.
  if (p.groundings.length < 2) return head;
  const list = p.groundings.map((t, i) => `      ${i === 0 ? '-> ' : '   '}${t}`).join('\n');
  return `${head}\n    die Sektion steht ${p.groundings.length}x ohne offenes div da, gesund waere 1x`
       + ` - der erste Rueckfall ist die Fehlstelle:\n${list}`;
}).join('\n');

for (const page of PAGES) {
  test(`${page}: jede Sektion schliesst genau die divs, die sie oeffnet`, () => {
    const problems = sectionDivBalance(read(page));
    assert.equal(
      problems.length, 0,
      'Sektion mit unausgeglichener div-Bilanz - alles danach faellt aus seinem Container:\n' +
      describeProblems(problems)
    );
  });
}

test('der Bilanz-Guard erkennt den Schaden, gegen den er gebaut ist', () => {
  // Der ECHTE Stand vor dem Fix, verkuerzt: das </div> in Z7 schloss .wrap
  // statt .feat-grid, .mod-grid stand danach ausserhalb des Containers.
  const broken = [
    '<section class="showcase" id="modules">',   // 1
    '  <div class="wrap">',                      // 2
    '    <div class="feat-grid">',               // 3
    '      <div class="feat-row">',              // 4
    '      </div>',                              // 5
    '    </div>',                                // 6
    '    </div>',                                // 7  <- die Fehlstelle
    '    <div class="mod-grid">',                // 8
    '    </div>',                                // 9
    '  </div>',                                  // 10 <- hier reisst die Bilanz
    '</section>',                                // 11
  ].join('\n');

  const problems = sectionDivBalance(broken);
  assert.equal(problems.length, 1, 'der Bruch muss gefunden werden');
  assert.equal(problems[0].kind, 'underflow');
  assert.equal(problems[0].section, 'showcase');

  // Der Riss wird dort gemeldet, wo er auffaellt - NICHT an der Fehlstelle.
  // Diese Zusicherung haelt die Grenze der Methode fest, damit niemand die
  // gemeldete Zeile fuer den Fehler haelt.
  assert.equal(problems[0].line, 10, 'gemeldet wird der Riss, nicht die Fehlstelle');

  // Zur Fehlstelle fuehren die Rueckfaelle auf die Grundtiefe: eine gesunde
  // Sektion hat genau einen, hier sind es zwei, und der ERSTE ist der Fehler.
  assert.equal(problems[0].groundings.length, 2, 'zwei Rueckfaelle statt einem');
  assert.equal(problems[0].groundings[0], 'Z7 </div> schliesst .wrap von Z2',
    `der erste Rueckfall muss die Fehlstelle sein, war:\n${problems[0].groundings.join('\n')}`);

  // Gegenprobe zur Gegenprobe: der reparierte Stand ist still.
  const fixed = broken.split('\n').filter((_, i) => i !== 6).join('\n');
  assert.deepEqual(sectionDivBalance(fixed), [], 'ohne das ueberzaehlige Tag meldet der Guard nichts');
});

test('der Bilanz-Guard zaehlt kein Markup aus Kommentaren, Skripten und Woerterbuechern', () => {
  // Alle drei Quellen haetten in dieser Datei einen Fehlalarm erzeugt: der
  // Kommentar ueber .mod-shots ENTHAELT die Zeichenfolge </div>, und die
  // Woerterbuecher tragen <code>- und <a>-Markup in Zeichenketten.
  const noise = [
    '<section class="platforms">',
    '  <div class="wrap">',
    '    <!-- The </div> above closes .mod-grid, which was missing. -->',
    '    <script>var s = "<div class=\\"x\\">";</script>',
    '    <style>.x::after { content: "</div>"; }</style>',
    '  </div>',
    '</section>',
  ].join('\n');

  assert.deepEqual(sectionDivBalance(noise), [], 'nur echtes Struktur-Markup zaehlt');
});

// ── (7) Eine Rechtsseite nennt ihren Stand nur EINMAL ────────────────────────

/**
 * `datenschutz.html` trug den Stand an zwei Stellen: im Untertitel oben
 * (16.08.2026) und in Abschnitt 14 unten (09.06.2026). Zwei Monate
 * Unterschied, in einem Dokument, dessen einziger Zweck Verbindlichkeit ist.
 * Das englische Gegenstueck war an beiden Stellen konsistent - die deutsche
 * Fassung widersprach also nur sich selbst, und keiner der bestehenden
 * Zwillings-Guards konnte das sehen: sie vergleichen Klassen und
 * Abschnittsstruktur, nicht Inhalte.
 *
 * Geprueft wird je Seite gegen sich selbst, nicht Seite gegen Seite: die
 * Rechtstexte duerfen unterschiedliche Staende haben (das Impressum ist ein
 * eigenes Dokument), eine einzelne Seite darf sich nur nicht widersprechen.
 */
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june',
  'july', 'august', 'september', 'october', 'november', 'december'];

const D_NUM = String.raw`(\d{1,2})\.(\d{1,2})\.(\d{4})`;
const D_WORD = String.raw`(\d{1,2})\s+(${MONTHS.join('|')})\s+(\d{4})`;

/**
 * Nur Daten zaehlen, die einen STAND nennen. Ein Rechtstext ist voller anderer
 * Daten - `datenschutz.html` nennt den Angemessenheitsbeschluss vom 10.07.2023,
 * und der ist ein Sachdatum, kein Stand. Die erste Fassung dieses Guards hat
 * genau daran auf beiden Seiten falsch angeschlagen.
 *
 * `\bStand\b` steht bewusst als ganzes Wort: "Standardvertragsklauseln"
 * enthaelt denselben Stamm und stand im selben Absatz wie das Sachdatum.
 */
function statedDates(html) {
  const text = stripComments(html).replace(/<[^>]+>/g, ' ');
  const found = new Map(); // ISO -> Originalschreibweise
  const anchor = String.raw`(?:\bStand\b|last updated)[\s\S]{0,45}?`;

  for (const m of text.matchAll(new RegExp(anchor + D_NUM, 'gi'))) {
    found.set(`${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`, `${m[1]}.${m[2]}.${m[3]}`);
  }
  for (const m of text.matchAll(new RegExp(anchor + D_WORD, 'gi'))) {
    const month = String(MONTHS.indexOf(m[2].toLowerCase()) + 1).padStart(2, '0');
    found.set(`${m[3]}-${month}-${m[1].padStart(2, '0')}`, `${m[1]} ${m[2]} ${m[3]}`);
  }
  return found;
}

for (const page of ['datenschutz.html', 'privacy.html', 'impressum.html']) {
  test(`${page}: nennt genau einen Stand`, () => {
    const dates = statedDates(read(page));
    assert.ok(dates.size > 0, 'die Seite muss einen Stand nennen');
    assert.equal(
      dates.size, 1,
      `widersprechende Standsangaben in einem Dokument:\n` +
      [...dates].map(([iso, raw]) => `  ${iso}  ("${raw}")`).join('\n')
    );
  });
}

test('der Stands-Guard erkennt den Schaden, gegen den er gebaut ist', () => {
  // Der ECHTE Stand vor dem Fix, beide Schreibweisen gemischt.
  const de = '<p class="subtitle">Stand: 16.08.2026</p><p>Diese Erklaerung hat den Stand vom <strong>09.06.2026</strong>.</p>';
  const found = statedDates(de);
  assert.equal(found.size, 2, 'der Widerspruch muss gefunden werden');
  assert.deepEqual([...found.keys()].sort(), ['2026-06-09', '2026-08-16']);

  // Beide Schreibweisen zaehlen als DASSELBE Datum, sonst schluege der Guard
  // auf jeder englischen Seite grundlos an.
  assert.equal(statedDates('<p>Stand: 16.08.2026</p><p>Last updated: 16 August 2026</p>').size, 1);

  // Und ein Sachdatum ohne "Stand" davor bleibt aussen vor - das ist der Fall,
  // an dem die erste Fassung dieses Guards falsch angeschlagen hat.
  assert.equal(statedDates(
    '<p>Stand: 16.08.2026</p><p>Angemessenheitsbeschluss der EU-Kommission vom 10.07.2023, '
    + 'ergaenzt durch Standardvertragsklauseln nach Art. 46 DSGVO.</p>').size, 1);

  // Und der reparierte Stand ist still.
  assert.equal(statedDates(de.replace('09.06.2026', '16.08.2026')).size, 1);
});

// ── (8) Die Kapitelmarken bleiben in der Minderheit ──────────────────────────

/**
 * `docs/index.html` fuehrt zwei Sorten Sektionskopf, und die Regel steht dort
 * ausformuliert im CSS: `.sec-head.lead` ist eine KAPITELMARKE (linksbuendig,
 * unter einem Eyebrow, groesser gesetzt), `.sec-head.center` gehoert zum
 * Kapitel darueber. Der Quelltext haelt ausdruecklich fest, dass die Zahl der
 * Kapitelmarken nicht weiter wachsen darf: "ab der Haelfte ist die
 * Unterscheidung wieder eine Liste."
 *
 * Genau diese Regel hat eine Design-Critique am 2026-08-20 als "Koepfe mal
 * links, mal zentriert ohne erkennbares Kriterium" gemeldet und vorgeschlagen,
 * alle Koepfe linksbuendig zu stellen - also den einen Schritt zu tun, vor dem
 * der Kommentar warnt. Eine Regel, die nur als Prosa im Stylesheet steht, ist
 * gegen so einen Vorschlag wehrlos; sie steht deshalb jetzt auch hier.
 */
function sectionHeads(html) {
  const body = stripComments(html);
  return [...body.matchAll(/<div class="sec-head([^"]*)"[^>]*>([\s\S]{0,400}?)<\/div>/g)].map((m) => ({
    lead: /\blead\b/.test(m[1]),
    centered: /\bcenter\b/.test(m[1]),
    eyebrow: /class="eyebrow"/.test(m[2]),
  }));
}

/**
 * Gezaehlt werden SEKTIONEN, nicht Sektionskoepfe - das ist die Grundmenge, die
 * der Kommentar im Stylesheet nennt ("vier von acht"). Zwei Flaechen tragen
 * keinen `.sec-head` (der Hero und die CTA-Box) und wuerden als Nenner fehlen:
 * gegen die Koepfe gerechnet stuenden dieselben vier Kapitelmarken bei 4 von 6
 * und der Guard schluege auf dem gesunden Stand an. Der Hero zaehlt mit, er ist
 * eine Flaeche der Seite wie die anderen.
 */
function sectionCount(html) {
  const body = stripComments(html);
  return (body.match(/<section\b/g) || []).length + (body.match(/<header class="hero"/g) || []).length;
}

test('index.html: Kapitelmarken bleiben hoechstens die Haelfte der Sektionen', () => {
  const html = read('index.html');
  const heads = sectionHeads(html);
  const sections = sectionCount(html);
  assert.ok(heads.length >= 6, `zu wenige Sektionskoepfe gefunden (${heads.length}) - Extraktor gebrochen?`);
  assert.ok(sections >= 7, `zu wenige Sektionen gefunden (${sections}) - Extraktor gebrochen?`);
  const lead = heads.filter((h) => h.lead).length;
  assert.ok(
    lead * 2 <= sections,
    `${lead} von ${sections} Sektionen sind Kapitelmarken. Ab der Haelfte ist die `
    + `Unterscheidung wieder eine Liste - siehe die Begruendung an .sec-head.lead.`
  );
});

test('index.html: der Eyebrow markiert die Kapitelmarke, nicht die Folgesektion', () => {
  const heads = sectionHeads(read('index.html'));
  const leadOhne = heads.filter((h) => h.lead && !h.eyebrow).length;
  const centerMit = heads.filter((h) => h.centered && h.eyebrow).length;
  assert.equal(leadOhne, 0, 'eine Kapitelmarke ohne Eyebrow: der Leser sieht keinen Kapitelanfang');
  assert.equal(centerMit, 0, 'eine zentrierte Folgesektion mit Eyebrow: sie gibt sich als Kapitel aus');
});

test('der Kapitelmarken-Guard erkennt den Schaden, gegen den er gebaut ist', () => {
  // Genau der Vorschlag aus der Critique vom 2026-08-20: alle Koepfe linksbuendig.
  const kopf = '<div class="sec-head lead"><span class="eyebrow">A</span></div>';
  const alleLead = ('<section>' + kopf + '</section>').repeat(6);
  assert.equal(sectionHeads(alleLead).filter((h) => h.lead).length, 6, 'Vorbedingung: sechs Kapitelmarken');
  assert.ok(6 * 2 > sectionCount(alleLead), 'der Guard muss hier anschlagen');

  // Der echte Stand ist still. Bis S6 (2026-10-30) lag er KNAPP an der Grenze
  // (fuenf von zehn), und dieser Test hielt das fest. Seit S7 sind es drei:
  // die Re-Critique fand sechs gleich gebaute Koepfe, und "Gehoert euch" und
  // die Fragen sind seitdem bewusst anders komponiert. Die Zusicherung ist
  // dieselbe: die Haelfte bleibt die Grenze. Zurueck auf Kapitelmarke gestellt
  // und um eine weitere Kapitelsektion ergaenzt (sechs von elf), schlaegt sie an.
  const html = read('index.html');
  const lead = sectionHeads(html).filter((h) => h.lead).length;
  const sections = sectionCount(html);
  assert.ok(lead * 2 <= sections, 'Vorbedingung: der echte Stand haelt die Regel');
  const back = html.replace('<div class="sec-head yours-statement reveal">', '<div class="sec-head lead reveal"><span class="eyebrow">x</span>')
    .replace('<div class="sec-head long-head reveal">', '<div class="sec-head lead reveal"><span class="eyebrow">y</span>')
    .replace('</main>', '<section><div class="sec-head lead"><span class="eyebrow">z</span></div></section></main>');
  assert.notEqual(back, html);
  const leadBack = sectionHeads(back).filter((h) => h.lead).length;
  assert.ok(leadBack * 2 > sectionCount(back), `${leadBack} Kapitelmarken bei ${sectionCount(back)} Sektionen haette der Guard durchgelassen`);
});

// ── (7) Ein Telefonrahmen hat die Proportion eines Telefons ──────────────────
/**
 * Zwei Fragen, die zusammen erst die Kopplung halten:
 *
 * a) Steht das Verhaeltnis an EINER Stelle? Ein Literal in einer Regel ist die
 *    Bauart, an der es schon einmal auseinandergelaufen ist - dieselbe Drift,
 *    die die Geraete-Radien in `site.css` schon hinter `--r-phone` gezwungen
 *    hat, nur eine Ebene groeber. Der Guard fragt nicht nach den beiden
 *    bekannten Klassennamen, sondern nach der REGEL: ein hochkant stehendes
 *    `aspect-ratio` auf diesen Seiten beschreibt immer einen Handyrahmen, also
 *    laeuft es ueber `var(--ar-phone)`. Querformat (die 4/3-Desktopaufnahme)
 *    bleibt erlaubt - sie ist kein Geraeterahmen.
 *
 * b) Misst dieser Name noch die Wirklichkeit? Ein sauber getokenter falscher
 *    Wert waere derselbe Fehler mit besserer Buchhaltung. Die 124 Mobil-PNGs
 *    unter `docs/screenshots/` sind die Quelle, und sie sind alle gleich gross;
 *    wer sie in einer anderen Geraetegroesse neu aufnimmt, faellt hier auf.
 */
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function pngSize(file) {
  const buf = readFileSync(file);
  assert.ok(buf.subarray(0, 8).equals(PNG_SIG), `${file} ist kein PNG`);
  return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
}

function mobileShotFiles() {
  const files = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = resolve(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('-mobile.png')) files.push(full);
    }
  };
  walk(SHOTS);
  return files;
}

/** Alle Stylesheet-Quellen der Doku-Seiten: die `<style>`-Bloecke plus jedes Blatt unter assets/. */
function docsStylesheets() {
  const sheets = readdirSync(resolve(DOCS, 'assets')).filter((f) => f.endsWith('.css')).sort()
    .map((f) => ({ where: `assets/${f}`, css: read(`assets/${f}`) }));
  for (const page of PAGES) {
    const html = read(page);
    const blocks = html.match(/<style\b[^>]*>[\s\S]*?<\/style>/gi) || [];
    blocks.forEach((block, i) => {
      sheets.push({ where: `${page} <style> #${i + 1}`, css: block.replace(/^<style\b[^>]*>/i, '').replace(/<\/style>$/i, '') });
    });
  }
  return sheets;
}

/**
 * Liefert jedes `aspect-ratio`, das als LITERAL geschrieben ist und hochkant
 * steht. `var(...)` zaehlt nicht - genau darauf soll es ja laufen.
 */
function portraitRatioLiterals(sheets) {
  const found = [];
  for (const { where, css } of sheets) {
    for (const rule of eachRule(css)) {
      for (const decl of rule.body.split(';')) {
        const m = decl.match(/(^|[^-\w])aspect-ratio\s*:\s*([^;]+)$/);
        if (!m) continue;
        const value = m[2].trim().replace(/\s*!important$/, '');
        if (value.includes('var(')) continue;
        const parts = value.split('/').map((n) => Number(n.trim()));
        if (parts.length !== 2 || !parts.every((n) => Number.isFinite(n) && n > 0)) continue;
        if (parts[0] >= parts[1]) continue;
        found.push({ where, selector: rule.selector, value });
      }
    }
  }
  return found;
}

function tokenRatio() {
  const css = read('assets/site.css');
  const m = css.match(/--ar-phone\s*:\s*([^;]+);/);
  assert.ok(m, '--ar-phone fehlt in docs/assets/site.css - die vier Handyrahmen haetten wieder keine gemeinsame Quelle');
  const parts = m[1].split('/').map((n) => Number(n.trim()));
  assert.equal(parts.length, 2, `--ar-phone muss ein Verhaeltnis "b / h" sein, war: ${m[1].trim()}`);
  return { w: parts[0], h: parts[1] };
}

test('docs: kein Handy-Seitenverhaeltnis steht als Literal in einer Regel', () => {
  const found = portraitRatioLiterals(docsStylesheets());
  assert.deepEqual(
    found, [],
    'hochkantes aspect-ratio als Literal - das ist die Bauart, an der .feat-phone (1320/1780) und '
    + '.mod-shot img (1320/1900) vom echten Mass weggelaufen sind. Es gehoert auf var(--ar-phone):\n'
    + found.map((f) => `  ${f.where}: ${f.selector} { aspect-ratio: ${f.value} }`).join('\n')
  );
});

test('docs: --ar-phone misst die Aufnahmen, die es rahmt', () => {
  const token = tokenRatio();
  const files = mobileShotFiles();
  assert.ok(files.length > 0, 'keine -mobile.png gefunden - der Guard haette nichts zu vergleichen');

  const sizes = new Map();
  for (const file of files) {
    const { w, h } = pngSize(file);
    const key = `${w}x${h}`;
    if (!sizes.has(key)) sizes.set(key, []);
    sizes.get(key).push(file.slice(SHOTS.length + 1));
  }

  assert.equal(
    sizes.size, 1,
    'die Handyaufnahmen haben nicht mehr alle dasselbe Mass, ein Token kann sie also nicht mehr '
    + 'gemeinsam rahmen:\n'
    + [...sizes].map(([k, v]) => `  ${k}: ${v.length}x, z.B. ${v[0]}`).join('\n')
  );

  const [w, h] = [...sizes.keys()][0].split('x').map(Number);
  assert.deepEqual(
    { w: token.w, h: token.h }, { w, h },
    `--ar-phone steht auf ${token.w} / ${token.h}, die ${files.length} Aufnahmen sind aber ${w}x${h}. `
    + 'Ein getokenter falscher Wert ist derselbe Fehler mit besserer Buchhaltung.'
  );
});

test('der Ratio-Guard erkennt den Schaden, gegen den er gebaut ist', () => {
  // Der ECHTE Stand vor dem Fix, beide Fundstellen woertlich.
  const kaputt = [{
    where: 'test',
    css: '.feat-phone { display: block; width: 100%; aspect-ratio: 1320 / 1780; object-fit: cover; }\n'
      + '@media (max-width: 700px) { .mod-shot img { width: 100%; aspect-ratio: 1320 / 1900; } }',
  }];
  const treffer = portraitRatioLiterals(kaputt);
  assert.equal(treffer.length, 2, 'beide Fundstellen muessen anschlagen - auch die im @media-Block');
  assert.deepEqual(treffer.map((f) => f.value), ['1320 / 1780', '1320 / 1900']);

  // Gegenprobe zur Gegenprobe: der reparierte Stand ist still - und das echte
  // Mass als Literal waere es NICHT. Ein Name, nicht ein richtiger Wert.
  const repariert = [{ where: 'test', css: kaputt[0].css.replace(/1320 \/ (?:1780|1900)/g, 'var(--ar-phone)') }];
  assert.deepEqual(portraitRatioLiterals(repariert), [], 'ueber den Token gefuehrt meldet der Guard nichts');
  assert.equal(
    portraitRatioLiterals([{ where: 'test', css: '.x { aspect-ratio: 1320 / 2867; }' }]).length, 1,
    'auch das RICHTIGE Verhaeltnis als Literal ist ein Treffer'
  );

  // Und Querformat bleibt erlaubt: die Desktopaufnahme ist kein Geraeterahmen.
  assert.deepEqual(
    portraitRatioLiterals([{ where: 'test', css: '.gal-frame img { aspect-ratio: 4 / 3; }' }]), [],
    '4/3 ist die Desktopaufnahme und darf als Literal stehen'
  );
});

// ── (8) Die Installationsseite: Befehle und Verweise gegen ihre Quelle ───────

/* ---------------------------------------------------------------------------
 * Die Critique vom 2026-09-29 fand auf `install.html` fuenf Anweisungen, die
 * gegen die Dateien verstiessen, die sie beschreiben, und keine davon haette
 * eine Suite gesehen:
 *   - "Port belegt": `3000:3000` in docker-compose.yml aendern - die Datei
 *     liest den Host-Port laengst aus `.env` (OIKOS_HTTP_PORT).
 *   - "Verschluesselungsfehler": `docker compose down -v` - die Compose-Datei
 *     bindet Host-Ordner ein, `-v` loescht dort nichts, der Fehler bleibt.
 *   - Schritt 2 nannte die `REPLACE_WITH_`-Platzhalter nicht, an denen der
 *     Server den Start verweigert.
 *   - Der Proxmox-Link zeigte auf `#tab-docker`. Das ist eine ID (der Knopf),
 *     also sprang der Browser brav hin - nur die Tab-Logik kennt `#docker`.
 *   - Portainer stand nirgends, obwohl installation.md einen Abschnitt hat.
 * Jede Zusage wird deshalb an der Stelle festgemacht, die sie wahr macht.
 * ------------------------------------------------------------------------- */

const INSTALL = 'install.html';
const repo = (p) => readFileSync(resolve(ROOT, p), 'utf8');

/** Beide Woerterbuchwerte eines Schluessels als reiner Text. */
function bothLangs(html, key) {
  return ['en', 'de'].map((lang) => {
    const raw = dictValue(dictBlock(html, lang), key);
    assert.ok(raw !== null, `${key} fehlt im ${lang}-Woerterbuch (oder steht in doppelten Anfuehrungszeichen)`);
    return [lang, stripTags(unescapeJs(raw))];
  });
}

/** Host-Port-Variable und Datenordner-Default, wie docker-compose.yml sie mappt. */
function composeFacts() {
  const yml = repo('docker-compose.yml');
  const port = yml.match(/"[^"]*\$\{(\w+):-3000\}:3000"/)?.[1];
  const data = yml.match(/\$\{DATA_DIR:-([^}]+)\}:\/data/)?.[1];
  assert.ok(port && data, 'docker-compose.yml: Port- oder Daten-Mapping nicht gefunden - Muster veraltet?');
  return { port, data, namedVolumes: /^volumes:/m.test(yml) };
}

/** Alle Befehlstexte der Seite: Codeplatten und Copy-Payloads. */
function commandTexts(html) {
  const body = stripComments(html.split('<script>\n  (function(){')[0]);
  const plates = [...body.matchAll(/<div class="code-block">([\s\S]*?)<\/div>/g)].map((m) => stripTags(m[1]));
  const copies = [...body.matchAll(/data-copy="([^"]*)"/g)].map((m) => decode(m[1].replace(/&#10;/g, '\n')));
  return [...plates, ...copies];
}

test('install.html: der Port-Weg nennt die Variable, die docker-compose.yml liest', () => {
  const html = read(INSTALL);
  const { port } = composeFacts();
  for (const key of ['trouble_port_change', 'trouble_nginx_port', 'success_remote']) {
    for (const [lang, text] of bothLangs(html, key)) {
      assert.ok(text.includes(port), `${key} (${lang}) nennt ${port} nicht: ${text}`);
    }
  }
  // Keine Anleitung, die Portzuordnung in der Compose-Datei von Hand zu aendern.
  assert.deepEqual(html.match(/\b\d{2,5}:3000\b/g) || [], [],
    `install.html schickt Leser in die Compose-Datei, obwohl sie ${port} aus .env liest`);
});

test('install.html: der Datenbank-Reset loescht den Ordner, den die Compose-Datei einbindet', () => {
  const html = read(INSTALL);
  const { data, namedVolumes } = composeFacts();
  assert.equal(namedVolumes, false,
    'docker-compose.yml hat jetzt benannte Volumes - dann waere `down -v` wieder ein Weg, Anleitung neu pruefen');
  const cmds = commandTexts(html);
  assert.ok(cmds.length > 15, `nur ${cmds.length} Befehle gefunden - Muster veraltet?`);
  assert.deepEqual(cmds.filter((c) => /down\s+-v\b/.test(c)), [],
    '`down -v` als Befehl: bei Host-Ordnern loescht es nichts, der Schluesselfehler bleibt');
  assert.ok(cmds.some((c) => c.includes(`rm -rf ${data}`)), `kein Reset-Befehl fuer ${data} gefunden`);
});

test('install.html: Schritt 2 und die Neustart-Hilfe nennen den Platzhalter, an dem der Server stoppt', () => {
  const html = read(INSTALL);
  // Der Praefix, an dem der Server stoppt, am laufenden Programm: server/auth.js
  // (test/helpers/auth-probe.js) verweigert den Start mit jedem Wert, der mit
  // dem Praefix des Installers beginnt, und startet mit einem echten Secret.
  const prefix = PLACEHOLDER_PREFIX;
  const { refused } = probeAuth({ secrets: [`${prefix}A_LONG_RANDOM_STRING`, `${prefix}SOMETHING_ELSE`, 'R+7k2wQmXn4pL9vTzYbF3jHsA6dEuGcK1oNrPiWxMlZ0'] });
  assert.deepEqual(refused, [true, true, false], `server/auth.js stoppt nicht am Praefix ${prefix}`);
  assert.ok(repo('server/db.js').includes(`DB_KEY.startsWith('${prefix}')`), 'server/db.js prueft einen anderen Praefix');
  const example = repo('.env.example');
  for (const v of ['SESSION_SECRET', 'DB_ENCRYPTION_KEY']) {
    assert.ok(new RegExp(`^${v}=${prefix}`, 'm').test(example), `.env.example liefert ${v} nicht mehr als ${prefix}...`);
  }
  for (const key of ['step_a2_edit', 'trouble_restart_desc']) {
    for (const [lang, text] of bothLangs(html, key)) {
      assert.ok(text.includes(prefix), `${key} (${lang}) nennt ${prefix} nicht`);
    }
  }
});

// Die Startseite traegt seit S4 (2026-10-24) keinen Schnellstart mehr - der
// Docker-Weg stand dort Befehl fuer Befehl ein zweites Mal. Die Mindestzahl gilt
// deshalb nur noch install.html (dort haelt sie den Extraktor ehrlich); die
// Startseite wird weiter geprueft, falls sie je wieder eine Datei laedt.
const MIN_DOWNLOADS = { 'index.html': 0, [INSTALL]: 2 };

test('docs: jede heruntergeladene Datei und jede Compose-Datei existiert im Repository', () => {
  for (const page of ['index.html', INSTALL]) {
    const html = read(page);
    const fetched = [...html.matchAll(/raw\.githubusercontent\.com\/ulsklyc\/yuvomi\/main\/([\w./-]+)/g)].map((m) => m[1]);
    const composed = [...html.matchAll(/compose -f ([\w./-]+\.ya?ml)/g)].map((m) => m[1]);
    assert.ok(fetched.length >= MIN_DOWNLOADS[page], `${page}: keine Download-URL gefunden - Muster veraltet?`);
    const missing = [...new Set([...fetched, ...composed])].filter((f) => !existsSync(resolve(ROOT, f)));
    assert.deepEqual(missing, [], `${page} verweist auf Dateien, die es im Repository nicht gibt`);
  }
  // Der Podman-Start ist woertlich der aus installation.md, nicht eine Nachdichtung.
  const up = 'podman compose -f podman-compose.yml up -d';
  assert.ok(read(INSTALL).includes(up) && read('installation.md').includes(up), `"${up}" fehlt auf der Seite oder in installation.md`);
});

/**
 * GitHubs Anker fuer eine Markdown-Ueberschrift: klein, alles ausser Buchstaben,
 * Ziffern, Leerzeichen, `-` und `_` faellt weg, Leerzeichen werden `-`. Ein
 * Gedankenstrich hinterlaesst deshalb ZWEI Bindestriche (`option-g--portainer`).
 */
function githubSlug(heading) {
  return heading.split(/<[^>]+>/).join('').replace(/`/g, '').trim().toLowerCase()
    .replace(/[^\p{L}\p{N} _-]/gu, '').replace(/ /g, '-');
}

function markdownAnchors(md) {
  const seen = new Map();
  const out = new Set();
  const body = md.replace(/^```[\s\S]*?^```/gm, '');
  for (const m of body.matchAll(/^#{1,6}\s+(.+?)\s*$/gm)) {
    const base = githubSlug(m[1]);
    const n = seen.get(base) || 0;
    seen.set(base, n + 1);
    out.add(n ? `${base}-${n}` : base);
  }
  for (const m of body.matchAll(/<a name="([^"]+)"/g)) out.add(m[1]);
  return out;
}

function brokenGuideAnchors(html, anchors) {
  return [...html.matchAll(/installation\.md#([^"'\s)]+)/g)].map((m) => m[1]).filter((a) => !anchors.has(a));
}

test('docs: jeder Anker in die installation.md trifft eine Ueberschrift', () => {
  const anchors = markdownAnchors(read('installation.md'));
  for (const page of ['index.html', INSTALL]) {
    assert.deepEqual(brokenGuideAnchors(read(page), anchors), [], `${page}: Anker ohne Ziel in docs/installation.md`);
  }
  assert.ok(read(INSTALL).includes('installation.md#option-g--portainer'), 'install.html verweist nicht mehr auf den Portainer-Abschnitt');
});

/** Seiteninterne Sprungziele: ein Tab-Slug (samt Alias) oder eine ID, die kein Tab-Knopf ist. */
function brokenHashLinks(html) {
  const body = stripComments(html);
  const tabIds = [...body.matchAll(/class="tab-btn[^"]*"[^>]*\sid="([\w-]+)"/g)].map((m) => m[1]);
  const slugs = new Set(tabIds.map((id) => id.replace(/^tab-/, '')));
  for (const m of body.matchAll(/TAB_ALIAS = \{([^}]*)\}/g)) for (const a of m[1].matchAll(/(\w+):/g)) slugs.add(a[1]);
  const ids = new Set([...body.matchAll(/\sid="([\w-]+)"/g)].map((m) => m[1]));
  return [...body.matchAll(/href=\\?"#([\w-]+)\\?"/g)].map((m) => m[1])
    .filter((h) => !slugs.has(h) && (!ids.has(h) || tabIds.includes(h)));
}

test('install.html: jeder seiteninterne Link trifft einen Tab oder eine Sektion', () => {
  const html = read(INSTALL);
  assert.deepEqual(brokenHashLinks(html), [],
    'Link auf einen Tab-KNOPF statt auf den Tab-Slug: der Browser springt, der Tab wechselt nicht');
  // Beide Sorten Ziel muessen vorkommen, sonst prueft der Guard ins Leere: ein
  // Tab-Slug (#installer, aus dem Windows-Hinweis) und eine Sektion (#open, aus
  // Proxmox Schritt 5). Bis 2026-09-29 stand hier `#docker` - den Link gibt es
  // nicht mehr, weil er den Proxmox-Leser aus seinem Scope warf; dass er nicht
  // zurueckkommt, haelt (15).
  assert.ok(html.includes('href="#installer"') && html.includes('href="#open"'), 'Tab- oder Sektions-Links nicht gefunden - Muster veraltet?');
});

test('die Installationsseiten-Guards erkennen den Schaden, gegen den sie gebaut sind', () => {
  // Der Stand vor dem Fix, woertlich.
  const alt = '<button class="tab-btn" role="tab" id="tab-docker" type="button"></button>'
    + '<p>the <a href="#tab-docker">Docker image</a> path</p>'
    + '<div class="code-block">docker compose down -v\n<span class="cmd">docker compose up -d</span></div>'
    + '<p>change <code>3000:3000</code> to e.g. <code>8080:3000</code>.</p>';
  assert.deepEqual(brokenHashLinks(alt), ['tab-docker']);
  assert.ok(commandTexts(alt).some((c) => /down\s+-v\b/.test(c)), 'der Reset-Guard sieht `down -v` nicht');
  assert.equal((alt.match(/\b\d{2,5}:3000\b/g) || []).length, 2, 'der Port-Guard sieht die Compose-Anleitung nicht');
  // Anker: der Gedankenstrich wird zu zwei Bindestrichen, ein falscher Slug faellt auf.
  const anchors = markdownAnchors('### Option G \u2014 Portainer (Stack or Git/GitOps)\n## Backup & Restore\n');
  assert.ok(anchors.has('option-g--portainer-stack-or-gitgitops') && anchors.has('backup--restore'));
  assert.deepEqual(brokenGuideAnchors('installation.md#option-g-portainer', anchors), ['option-g-portainer']);
});

/**
 * Die Wahl zuerst (S8, Re-Critique 24.10.). Die Plattformwahl ist der Zweck
 * der Seite, und sie begann bei 1440x900 erst bei y=1426 und am Telefon nach
 * anderthalb Bildschirmen: zwischen Hero und `#install` stand eine eigene
 * Sektion mit drei Voraussetzungs-Karten. Jetzt folgt `#install` direkt auf
 * den Hero, die Tab-Leiste steht vor den Voraussetzungen, und die
 * Voraussetzungen sind eine Zeile (<details>) unter den Tabs.
 */
function choiceFirstFindings(html) {
  const body = stripComments(html.split('</head>')[1] || html).replace(/<script\b[^>]*>[\s\S]*?<\/script\b[^>]*>/gi, ' ');
  const found = [];
  const heroEnd = body.indexOf('</header>', body.indexOf('class="hero"'));
  const install = body.indexOf('id="install"');
  const tabs = body.indexOf('role="tablist"');
  const needs = body.indexOf('data-t="prereq_title"');
  if (heroEnd < 0 || install < 0 || tabs < 0 || needs < 0) return ['Hero, #install, Tab-Leiste oder Voraussetzungen nicht gefunden - Muster veraltet?'];
  if (/<section\b/.test(body.slice(heroEnd, body.lastIndexOf('<', install)))) found.push('zwischen Hero und #install steht eine Sektion');
  if (needs < tabs) found.push('die Voraussetzungen stehen vor der Tab-Leiste');
  return found;
}

test('install.html: die Plattformwahl folgt direkt auf den Hero, vor den Voraussetzungen', () => {
  assert.deepEqual(choiceFirstFindings(read(INSTALL)), []);
});

test('der Wahl-zuerst-Guard erkennt den Schaden, gegen den er gebaut ist', () => {
  // Der Stand vor S8, im Gerippe.
  const alt = '<head></head><body><header class="hero"><h1>Install</h1></header>'
    + '<section id="prerequisites"><h2 data-t="prereq_title">What you need</h2></section>'
    + '<section class="alt" id="install"><div class="tab-bar" role="tablist"></div></section>';
  assert.deepEqual(choiceFirstFindings(alt), ['zwischen Hero und #install steht eine Sektion', 'die Voraussetzungen stehen vor der Tab-Leiste']);
  // Ein Kommentar oder Skript zaehlt nicht als Struktur.
  const ok = '<head></head><body><header class="hero"></header><!-- <section> -->'
    + '<section id="install"><div role="tablist"></div><details><summary data-t="prereq_title">x</summary></details></section>';
  assert.deepEqual(choiceFirstFindings(ok), []);
});

// ── (9) Die Modulsektion ist gegliedert wie das Menue der App ────────────────

/**
 * Seit der Critique vom 2026-09-29 folgt `#modules` den Gruppen der App-
 * Navigation (Planen, Haushalt, Menschen, Finanzen) plus einer Gruppe fuer das,
 * was nicht im Menue, sondern in den Einstellungen wohnt. Das ist eine Zusage
 * ueber die App, und die App kann sie still brechen: ein Modul wandert in
 * `public/router.ts` in eine andere `NAV_SECTION`, oder die Gruppe heisst in
 * den Locales anders. Die Quelle ist deshalb der Router, nicht diese Datei.
 *
 * Die Zuordnung Seitenschluessel -> Modul-ID ist die einzige Handpflege hier.
 * Ein neuer Eintrag auf der Seite ohne Zuordnung faellt auf ("ohne Zuordnung"),
 * statt ungeprueft durchzurutschen. `null` heisst: steht nicht im Menue.
 */
const PAGE_MODULE = {
  f_tasks: 'tasks', m_cal: 'calendar', m_sched: 'schedule', m_notes: 'notes', m_contacts: 'contacts',
  f_meals: 'meals', m_recipes: 'recipes', m_shop: 'shopping', m_pantry: 'pantry',
  m_house: 'housekeeping', m_waste: 'waste', m_docs: 'documents', m_inv: 'inventory', m_rewards: 'rewards',
  f_health: 'health', m_bday: 'birthdays', f_budget: 'budget',
  m_family: null, m_rem: null, m_api: null, m_backup: null,
};
/**
 * Bis Runde 2 (2026-09-29) stand hier eine Ausnahme: `RIDES_ALONG = { contacts:
 * 'notes' }`. Notizen & Kontakte war EINE Karte (wie die README-Zeile) und
 * stand bei den Notizen; die Kontakte "reisten mit" und wurden gegen ihre
 * Menuegruppe gar nicht geprueft. Deshalb fing der Guard nie, dass die Seite
 * "gegliedert wie die App" sagte und die Kontakte unter Planen zeigte, waehrend
 * die App sie unter Menschen fuehrt - die Ausnahme WAR der blinde Fleck. Jetzt
 * stehen beide als eigene Eintraege in ihrer Gruppe und werden wie jedes Modul
 * geprueft; die README-Zeile halten die Modulzahl-Guards unter (3).
 */
const NOT_A_MODULE = new Set(['dashboard', 'settings']);

/** Die Menue-Eintraege des Routers in Reihenfolge: [{ module, section }]. */
function routerNav(src) {
  return [...src.matchAll(/\{ path: '[^']*',[^\n]*?module: '(\w+)',\s*section: NAV_SECTION\.(\w+)/g)]
    .map((m) => ({ module: m[1], section: m[2] }))
    .filter((e) => !NOT_A_MODULE.has(e.module));
}

/** Die Gruppen der Seite: [{ group, keys: ['f_tasks', 'm_cal', …] }]. */
function pageGroups(html) {
  const body = stripComments(html);
  const from = body.indexOf('id="modGrid"');
  const to = body.indexOf('id="modToggle"', from);
  assert.ok(from > 0 && to > from, 'Modulraster (#modGrid bis #modToggle) nicht gefunden - Markup umgebaut?');
  return body.slice(from, to).split('class="mod-group-head" data-t="grp_').slice(1).map((chunk) => ({
    group: chunk.match(/^(\w+)"/)[1],
    keys: [...chunk.matchAll(/data-t="((?:f|m)_[a-z]+)_t"/g)].map((m) => m[1]),
  }));
}

/** Alle Abweichungen zwischen Seite und Router, als lesbare Zeilen. */
function navGroupProblems(html, routerSrc) {
  const nav = routerNav(routerSrc);
  const problems = [];
  const where = new Map(); // Modul -> Gruppe auf der Seite
  const order = new Map(); // Gruppe -> kompakte Eintraege in Seitenreihenfolge
  for (const { group, keys } of pageGroups(html)) {
    order.set(group, []);
    // Das ausfuehrliche Modul (f_) fuehrt seine Gruppe an - gewollt, nicht
    // Menue-Reihenfolge. Es steht deshalb VORN oder gar nicht; die Reihenfolge
    // gegen den Router gilt fuer die kompakten Eintraege dahinter.
    const feats = keys.filter((k) => k.startsWith('f_'));
    if (feats.length > 1 || (feats.length === 1 && keys[0] !== feats[0])) {
      problems.push(`${group}: das ausfuehrliche Modul steht nicht vorn (${keys.join(', ')})`);
    }
    for (const key of keys) {
      if (!(key in PAGE_MODULE)) { problems.push(`${key}: ohne Zuordnung in PAGE_MODULE`); continue; }
      const mod = PAGE_MODULE[key];
      if (mod === null) {
        if (group !== 'settings') problems.push(`${key}: steht nicht im Menue, aber in der Gruppe ${group}`);
        continue;
      }
      where.set(mod, group);
      if (!key.startsWith('f_')) order.get(group).push(mod);
    }
  }
  for (const { module, section } of nav) {
    const actual = where.get(module);
    if (actual === undefined) problems.push(`${module}: steht im Menue (${section}), fehlt auf der Seite`);
    else if (actual !== section) problems.push(`${module}: Menue-Gruppe ${section}, auf der Seite ${actual}`);
  }
  for (const [group, mods] of order) {
    const want = nav.filter((e) => e.section === group).map((e) => e.module)
      .filter((m) => mods.includes(m));
    if (JSON.stringify(mods) !== JSON.stringify(want)) {
      problems.push(`${group}: Reihenfolge ${mods.join(', ')} statt wie im Menue ${want.join(', ')}`);
    }
  }
  return problems;
}

const ROUTER = () => routerSource();

test('index.html: die Modulgruppen sind die Menuegruppen des Routers, in seiner Reihenfolge', () => {
  const nav = routerNav(ROUTER());
  assert.ok(nav.length >= 15, `nur ${nav.length} Menue-Eintraege im Router gefunden - Muster veraltet?`);
  const groups = pageGroups(read('index.html')).map((g) => g.group);
  assert.deepEqual(groups, ['plan', 'household', 'people', 'finance', 'settings'],
    'Gruppen der Modulsektion nicht in der Reihenfolge des Menues (plus Einstellungen am Ende)');
  assert.deepEqual(navGroupProblems(read('index.html'), ROUTER()), []);
});

/**
 * Der Modulkatalog startet als Inhaltsangabe (S7, Entscheidung Ulas
 * 2026-10-24): zugeklappt nur Gruppenkoepfe mit Symbol und Namen je Modul,
 * die vier Feature-Karten (Behauptung, Satz, Stichpunkte, Telefon) und alle
 * Beschreibungen erst mit dem Knopf. Vorher blieben die Karten stehen, und
 * die Sektion lief bei 1440px 2.595px. Die Regeln gelten nur am Bildschirm,
 * damit der Ausdruck alles zeigt; ohne JS (kein html.js) steht ohnehin alles.
 */
const COLLAPSED = 'html.js .mod-groups:not(.expanded)';
function showcaseCollapsedFindings(html) {
  const found = [];
  const body = stripComments(html);
  const grid = (body.match(/<div class="([^"]*)" id="modGrid">/) || [])[1];
  if (grid === undefined) return ['#modGrid nicht gefunden'];
  if (/\bexpanded\b/.test(grid)) found.push('#modGrid startet aufgeklappt');
  const btn = (body.match(/<button\b[^>]*\bid="modToggle"[^>]*>/) || [])[0] || '';
  if (!/aria-expanded="false"/.test(btn) || !/aria-controls="modGrid"/.test(btn)) found.push('#modToggle ohne aria-expanded="false" / aria-controls="modGrid"');
  const rules = inlineStyles(html).flatMap((css) => [...eachRule(css)]);
  const hides = (part) => rules.some((r) => /display:\s*none/.test(r.body)
    && r.at.some((a) => a.replace(/\s+/g, '') === '@mediascreen')
    && r.selector.split(',').map((x) => x.trim()).includes(`${COLLAPSED} ${part}`));
  for (const part of ['.feat-visual', '.feat-info > h4', '.feat-info > p', '.feat-list', '.mod-card p']) {
    if (!hides(part)) found.push(`zugeklappt sichtbar: ${part} (keine Regel ${COLLAPSED} ${part} { display: none } unter @media screen)`);
  }
  return found;
}

test('index.html: der Modulkatalog startet zugeklappt als Inhaltsangabe', () => {
  assert.deepEqual(showcaseCollapsedFindings(read('index.html')), []);
});

test('der Inhaltsangabe-Guard erkennt den Schaden, gegen den er gebaut ist', () => {
  const html = read('index.html');
  const open = html.replace('<div class="mod-groups" id="modGrid">', '<div class="mod-groups expanded" id="modGrid">');
  assert.notEqual(open, html);
  assert.deepEqual(showcaseCollapsedFindings(open), ['#modGrid startet aufgeklappt']);
  const cards = html.replace(`      ${COLLAPSED} .feat-visual,\n`, '');
  assert.notEqual(cards, html);
  assert.ok(showcaseCollapsedFindings(cards).some((f) => /zugeklappt sichtbar: \.feat-visual/.test(f)));
});

test('index.html: die Gruppenkoepfe heissen wie im Menue der App', () => {
  const html = read('index.html');
  const LOCALE_KEY = { plan: 'sectionPlan', household: 'sectionHousehold', people: 'sectionPeople',
    finance: 'sectionFinance', settings: 'settings' };
  for (const lang of ['en', 'de']) {
    const nav = JSON.parse(readFileSync(resolve(ROOT, `public/locales/${lang}.json`), 'utf8')).nav;
    const block = dictBlock(html, lang);
    for (const [group, key] of Object.entries(LOCALE_KEY)) {
      assert.equal(dictValue(block, `grp_${group}`), nav[key],
        `grp_${group} (${lang}) weicht von nav.${key} in public/locales/${lang}.json ab`);
    }
  }
});

test('der Menuegruppen-Guard erkennt den Schaden, gegen den er gebaut ist', () => {
  const html = read('index.html');
  const card = (key) => `<h4 data-t="${key}_t">x</h4>`;
  const page = (groups) => '<div id="modGrid">'
    + groups.map(([g, keys]) => `<h3 class="mod-group-head" data-t="grp_${g}">${g}</h3>` + keys.map(card).join('')).join('')
    + '</div><button id="modToggle">';
  const healthy = page([
    // R19 (Ulas 2026-10-16): Belohnungen unter Planen, Schichtplan am Ende.
    ['plan', ['f_tasks', 'm_cal', 'm_rewards', 'm_notes', 'm_sched']],
    ['household', ['f_meals', 'm_recipes', 'm_shop', 'm_pantry', 'm_house', 'm_waste', 'm_docs', 'm_inv']],
    ['people', ['f_health', 'm_contacts', 'm_bday']],
    ['finance', ['f_budget']],
    ['settings', ['m_family', 'm_rem', 'm_api', 'm_backup']],
  ]);
  assert.deepEqual(navGroupProblems(healthy, ROUTER()), [], 'Vorbedingung: die Router-Reihenfolge ist still');
  // Vorrat im falschen Kapitel, eine Einstellung im Menue, ein unbekannter Eintrag.
  const moved = healthy.replace("'m_pantry'", '')
    .replace('<h4 data-t="m_pantry_t">x</h4>', '')
    .replace('<h4 data-t="m_cal_t">x</h4>', '<h4 data-t="m_cal_t">x</h4><h4 data-t="m_pantry_t">x</h4>')
    .replace('<h4 data-t="m_bday_t">x</h4>', '<h4 data-t="m_bday_t">x</h4><h4 data-t="m_backup_t">x</h4><h4 data-t="m_new_t">x</h4>');
  const found = navGroupProblems(moved, ROUTER()).join('\n');
  assert.match(found, /pantry: Menue-Gruppe household, auf der Seite plan/);
  assert.match(found, /m_backup: steht nicht im Menue, aber in der Gruppe people/);
  assert.match(found, /m_new: ohne Zuordnung/);
  // Vertauschte Reihenfolge innerhalb einer Gruppe.
  const swapped = healthy.replace('<h4 data-t="m_cal_t">x</h4><h4 data-t="m_rewards_t">x</h4>',
    '<h4 data-t="m_rewards_t">x</h4><h4 data-t="m_cal_t">x</h4>');
  assert.match(navGroupProblems(swapped, ROUTER()).join('\n'), /plan: Reihenfolge rewards, calendar/);
  // Das ausfuehrliche Modul rutscht aus der Spitze seiner Gruppe.
  const featLate = healthy.replace('<h4 data-t="f_tasks_t">x</h4><h4 data-t="m_cal_t">x</h4>',
    '<h4 data-t="m_cal_t">x</h4><h4 data-t="f_tasks_t">x</h4>');
  assert.match(navGroupProblems(featLate, ROUTER()).join('\n'), /plan: das ausfuehrliche Modul steht nicht vorn/);
  // Der Anlass von Runde 2: die Kontakte wieder bei den Notizen (Planen).
  const contactsInPlan = healthy.replace('<h4 data-t="m_contacts_t">x</h4>', '')
    .replace('<h4 data-t="m_notes_t">x</h4>', '<h4 data-t="m_notes_t">x</h4><h4 data-t="m_contacts_t">x</h4>');
  assert.match(navGroupProblems(contactsInPlan, ROUTER()).join('\n'), /contacts: Menue-Gruppe people, auf der Seite plan/);
  // Und ein Modul, das der Router kennt, das auf der Seite aber fehlt.
  assert.match(navGroupProblems(healthy.replace('<h4 data-t="m_waste_t">x</h4>', ''), ROUTER()).join('\n'),
    /waste: steht im Menue \(household\), fehlt auf der Seite/);
  assert.ok(html.includes('id="modGrid"'));
});

// ── (10) Die Familien-Sektion verspricht nur, was der Code haelt ─────────────

/**
 * `#family` spricht aus Sicht der Familie und macht dabei Zusagen, die an
 * je einer Stelle im Code haengen. Jede Zeile hier: WAS die Seite sagt (in
 * beiden Sprachen) und WORAN es haengt. Faellt die Stelle im Code weg, wird die
 * Zusage falsch, ohne dass sich an der Seite etwas aendert - genau die Drift,
 * die Schritt 1 dieser Critique an sechs Stellen aufgeraeumt hat.
 */
const FAMILY_CLAIMS = [
  {
    key: 'fam_1_d', what: 'das Tablet hakt fuer eine gewaehlte Person ab',
    says: { en: /pick who did it/, de: /wer sie erledigt hat/ },
    holds: (s) => s.display.includes("method: 'PATCH', pattern: /^\\/tasks\\/\\d+\\/status$/"),
    where: 'server/display-scopes.js DISPLAY_WRITE_ROUTES (PATCH /tasks/:id/status)',
  },
  {
    key: 'fam_2_d', what: 'die Einkaufsliste bleibt offline lesbar',
    says: { en: /shopping list .* without signal/, de: /Einkaufsliste bleibt lesbar/ },
    holds: (s) => /API_CACHE_WHITELIST = \[[^\]]*'\/shopping'/.test(s.sw),
    where: "public/sw.js API_CACHE_WHITELIST ('/shopping')",
  },
  {
    key: 'fam_2_d', what: 'Push nennt seine Bedingung (HTTPS)',
    says: { en: /notifications/, de: /Mitteilung/ },
    holds: (s, text) => /HTTPS/.test(text) && /\*\*Requires HTTPS\*\*/.test(s.spec),
    where: 'docs/SPEC.md "Web Push (PWA) ... Requires HTTPS" - und die Seite sagt es dazu',
  },
  {
    key: 'fam_3_d', what: 'drei Zugriffsstufen je Modul',
    says: { en: /full, read only or not at all/, de: /voll, nur lesen oder gar nicht/ },
    holds: (s) => /MODULE_ACCESS_LEVELS = Object\.freeze\(\['none', 'read', 'write'\]\)/.test(s.permissions),
    where: 'server/authorize/catalog.ts MODULE_ACCESS_LEVELS',
  },
  {
    key: 'fam_3_d', what: 'ein Kind als Familienrolle',
    says: { en: /child/, de: /Kind/ },
    holds: (s) => /FAMILY_ROLES = Object\.freeze\(\[[^\]]*'child'/.test(s.permissions),
    where: "server/authorize/catalog.ts FAMILY_ROLES ('child')",
  },  // Der Weg der Eingeladenen (Re-Critique R3): die Karte unter den drei
  // Szenen nennt die Gueltigkeit des Links. Aendert sich die Frist im Dienst,
  // stimmt die Zahl auf der Seite nicht mehr.
  {
    key: 'fam_inv_1', what: 'der Einladungslink gilt sieben Tage',
    says: { en: /seven days/, de: /sieben Tage/ },
    holds: (s) => /INVITE_TTL_MS = 7 \* 24 \* 60 \* 60 \* 1000/.test(s.invites),
    where: 'server/services/invites.js INVITE_TTL_MS',
  },
  {
    key: 'fam_inv_2', what: 'ohne Passwort-Anmeldung fragt /join kein Passwort',
    says: { en: /single sign-on/, de: /Single Sign-on/ },
    // Der Anker ist die Route; dass `password_required` dem Schalter folgt,
    // prueft test-sso-only.js an ihr ("kein Weg legt ein Konto an ...").
    holds: (s) => s.auth.routes.has('GET /invites/preview'),
    where: 'server/auth.js GET /invites/preview password_required',
  },
];

function familySources() {
  const src = (p) => readFileSync(resolve(ROOT, p), 'utf8');
  return {
    display: src('server/display-scopes.js'),
    sw: src('public/sw.js'),
    permissions: src('server/authorize/catalog.ts'),
    spec: read('SPEC.md'),
    invites: src('server/services/invites.js'),
    // Routen der Auth-Fassade am laufenden Programm (test/helpers/auth-probe.js).
    auth: probeAuth(),
  };
}

/** Zusagen, die die Seite macht und der Code nicht (mehr) haelt. */
function brokenFamilyClaims(html, sources) {
  const broken = [];
  for (const lang of ['en', 'de']) {
    const block = dictBlock(html, lang);
    for (const c of FAMILY_CLAIMS) {
      const raw = dictValue(block, c.key);
      const text = raw === null ? '' : stripTags(unescapeJs(raw));
      if (!c.says[lang].test(text)) continue;
      if (!c.holds(sources, text)) broken.push(`${c.key} (${lang}): ${c.what} - haengt an ${c.where}`);
    }
  }
  return broken;
}

test('index.html: jede Zusage der Familien-Sektion haengt am Code', () => {
  const html = read('index.html');
  // Vorbedingung: die Tabelle ist nicht veraltet - jede Zusage steht noch auf
  // der Seite. Sonst pruefte der Guard still nichts mehr.
  for (const lang of ['en', 'de']) {
    const block = dictBlock(html, lang);
    for (const c of FAMILY_CLAIMS) {
      const text = stripTags(unescapeJs(dictValue(block, c.key) || ''));
      assert.match(text, c.says[lang], `${c.key} (${lang}) sagt "${c.what}" nicht mehr - FAMILY_CLAIMS nachziehen`);
    }
  }
  assert.deepEqual(brokenFamilyClaims(html, familySources()), []);
});

test('der Familien-Guard erkennt den Schaden, gegen den er gebaut ist', () => {
  const html = read('index.html');
  const real = familySources();
  // Der Code verliert eine Faehigkeit, die Seite bleibt stehen.
  const noShopping = { ...real, sw: real.sw.replace(/'\/shopping', /, '') };
  assert.match(brokenFamilyClaims(html, noShopping).join('\n'), /fam_2_d \(en\): die Einkaufsliste/);
  const readOnlyTablet = { ...real, display: real.display.replace(/method: 'PATCH'/, "method: 'GET'") };
  assert.match(brokenFamilyClaims(html, readOnlyTablet).join('\n'), /fam_1_d \(de\): das Tablet hakt/);
  const shorterInvite = { ...real, invites: real.invites.replace('INVITE_TTL_MS = 7 *', 'INVITE_TTL_MS = 3 *') };
  assert.match(brokenFamilyClaims(html, shorterInvite).join('\n'), /fam_inv_1 \(en\): der Einladungslink gilt sieben Tage/);
  // Die Seite verschweigt die Bedingung: Push ohne HTTPS-Hinweis.
  const quiet = html.replace(/ \(your server needs HTTPS for that\)/g, '').replace(/ \(dafür braucht euer Server HTTPS\)/g, '');
  assert.notEqual(quiet, html, 'Vorbedingung: der HTTPS-Hinweis steht in beiden Sprachen woertlich so');
  const found = brokenFamilyClaims(quiet, real).join('\n');
  assert.match(found, /fam_2_d \(en\): Push nennt seine Bedingung/);
  assert.match(found, /fam_2_d \(de\): Push nennt seine Bedingung/);
});

// ── (11) Das Sprungmenue trifft seine Sektionen ─────────────────────────────

/** Ziele des Sprungmenues, die keine ID auf der Seite treffen. */
function deadJumpTargets(html) {
  const body = stripComments(html);
  const menu = body.match(/<details class="nav-jump"[\s\S]*?<\/details>/)?.[0] || '';
  const ids = new Set([...body.matchAll(/\sid="([\w-]+)"/g)].map((m) => m[1]));
  return [...menu.matchAll(/href="#([\w-]+)"/g)].map((m) => m[1]).filter((h) => !ids.has(h));
}

test('index.html: jedes Ziel des Sprungmenues ist eine Sektion, und die Familie steht darin', () => {
  const html = read('index.html');
  assert.deepEqual(deadJumpTargets(html), [], 'Sprungmenue-Eintrag ohne Ziel: der Scroll-Spy markiert ihn nie');
  assert.match(html.match(/<details class="nav-jump"[\s\S]*?<\/details>/)[0], /href="#family"/,
    'die Familien-Sektion fehlt im Sprungmenue');
  // Gegenprobe: ein Ziel ohne ID faellt auf.
  assert.deepEqual(deadJumpTargets(html.replace('id="family"', 'id="familie"')), ['family']);
});

// ── (12) Die Farben der Seite folgen der App; geteilte Regeln stehen einmal ──
/**
 * Anlass (Critique 2026-09-29): sechs der Modultoene der Seite stammten aus der
 * Zeit, als jedes Modul der App seinen eigenen Ton hatte (Rezepte Teal,
 * Einkauf Pink, Notizen Bernstein ...). Die App ist seit Block 2 auf neun
 * Familientoene umgezogen, die Seite nicht - "gleiche Farbe, gleicher
 * Lebensbereich" sagte dort etwas, das die App nicht mehr sagt. Dazu standen
 * die Dark-Flaechen noch auf dem Stand vor der Dark-Kur der App, und die
 * Rechtsseiten trugen denselben Style-Block zweimal byteweise und ein drittes
 * Mal abgewandelt.
 *
 * Geprueft wird deshalb die QUELLE, nicht ein Abschrieb: beide Dateien werden
 * gelesen und verglichen. Wer tokens.css aendert und die Seite nicht, faellt
 * hier auf - und umgekehrt.
 */
const APP_TOKENS = () => readFileSync(resolve(ROOT, 'public/styles/tokens.css'), 'utf8');

/** Die Deklarationen eines Blocks als geordnete Liste [name, wert] (Kommentare entfernt). */
function declarations(body) {
  return body.replace(/\/\*[\s\S]*?\*\//g, '').split(';')
    .map((d) => d.trim()).filter(Boolean)
    .map((d) => { const i = d.indexOf(':'); return [d.slice(0, i).trim(), d.slice(i + 1).trim().replace(/\s+/g, ' ')]; });
}

/** Die drei Token-Bloecke von site.css: :root, [data-theme="dark"] und der Media-Zwilling. */
function siteTokenBlocks(css) {
  const blocks = { light: null, darkToggle: null, darkMedia: null };
  for (const rule of eachRule(css)) {
    if (rule.selector === ':root' && !rule.at.length && !blocks.light) blocks.light = declarations(rule.body);
    else if (rule.selector === '[data-theme="dark"]' && !rule.at.length) blocks.darkToggle = declarations(rule.body);
    else if (rule.selector === ':root:not([data-theme="light"])' && rule.at.some((a) => /prefers-color-scheme:\s*dark/.test(a))) blocks.darkMedia = declarations(rule.body);
  }
  return blocks;
}

/** Werte der App: `--_family-*` hell (erster Treffer) und dunkel (alle weiteren, muessen gleich sein). */
function appFamilies(tokens) {
  const fam = {};
  for (const m of tokens.matchAll(/--_family-([a-z]+):\s*(#[0-9A-Fa-f]{6})\b/g)) {
    (fam[m[1]] ||= []).push(m[2].toUpperCase());
  }
  const out = {};
  for (const [name, values] of Object.entries(fam)) {
    const dark = [...new Set(values.slice(1))];
    assert.equal(dark.length, 1, `tokens.css: --_family-${name} hat in den Dark-Bloecken verschiedene Werte (${dark.join(', ')})`);
    out[name] = { light: values[0], dark: dark[0] };
  }
  return out;
}

/** `--module-<name>: var(--_family-<fam>)` aus tokens.css. */
function appModuleFamilies(tokens) {
  return Object.fromEntries([...tokens.matchAll(/--module-([a-z-]+):\s*var\(--_family-([a-z]+)\)/g)].map((m) => [m[1], m[2]]));
}

/** Abweichungen der Seitenfarben von der App, als lesbare Liste. */
function colourDrift(siteCss, tokens) {
  const found = [];
  const app = appFamilies(tokens);
  const blocks = siteTokenBlocks(siteCss);
  for (const [k, v] of Object.entries(blocks)) if (!v) found.push(`site.css: Block ${k} nicht gefunden`);
  if (found.length) return found;
  const get = (list, name) => list.find(([n]) => n === name)?.[1];
  const hex = (v) => (v || '').toUpperCase();

  // Acht Familien als --f-*; die neunte (overview) IST der Akzent.
  const families = Object.keys(app).filter((f) => f !== 'overview');
  if (families.length !== 8) found.push(`tokens.css fuehrt ${families.length + 1} Familien statt neun - Guard und Kommentar nachziehen`);
  for (const f of families) {
    if (hex(get(blocks.light, `--f-${f}`)) !== app[f].light) found.push(`--f-${f} (light): Seite ${get(blocks.light, `--f-${f}`)}, App ${app[f].light}`);
    for (const k of ['darkToggle', 'darkMedia']) {
      if (hex(get(blocks[k], `--f-${f}`)) !== app[f].dark) found.push(`--f-${f} (${k}): Seite ${get(blocks[k], `--f-${f}`)}, App ${app[f].dark}`);
    }
  }
  if (hex(get(blocks.light, '--accent')) !== app.overview.light) found.push(`--accent (light) ist nicht --_family-overview ${app.overview.light}`);
  if (hex(get(blocks.darkToggle, '--accent')) !== app.overview.dark) found.push(`--accent (dark) ist nicht --_family-overview ${app.overview.dark}`);

  // Jedes Modul-Token ist ein Alias auf die Familie, die die App ihm gibt.
  const appModules = appModuleFamilies(tokens);
  const mods = blocks.light.filter(([n]) => n.startsWith('--m-'));
  if (mods.length < 10) found.push(`nur ${mods.length} --m-* in site.css gefunden - Regex veraltet?`);
  for (const [name, value] of mods) {
    const m = value.match(/^var\(--f-([a-z]+)\)$/);
    const mod = name.slice(4);
    if (!m) { found.push(`${name}: ${value} ist kein Alias auf ein --f-*`); continue; }
    if (!appModules[mod]) { found.push(`${name}: die App kennt kein --module-${mod}`); continue; }
    if (appModules[mod] !== m[1]) found.push(`${name}: Seite --f-${m[1]}, App --_family-${appModules[mod]}`);
  }
  // Die Dark-Listen setzen nur Familien, nie Module - sonst laufen sie wieder auseinander.
  for (const k of ['darkToggle', 'darkMedia']) {
    for (const [n] of blocks[k]) if (n.startsWith('--m-')) found.push(`${n} steht im Dark-Block ${k} - dort gehoeren nur die --f-*`);
  }
  // Die beiden Dark-Listen sind Zwillinge: gleiche Deklarationen, gleiche Werte, gleiche Reihenfolge.
  const a = blocks.darkToggle.map((d) => d.join(': '));
  const b = blocks.darkMedia.map((d) => d.join(': '));
  if (a.join('\n') !== b.join('\n')) {
    const onlyA = a.filter((x) => !b.includes(x));
    const onlyB = b.filter((x) => !a.includes(x));
    found.push(`Dark-Zwillinge weichen ab - nur [data-theme]: ${onlyA.join(' | ') || '(Reihenfolge)'}; nur Media: ${onlyB.join(' | ') || '(Reihenfolge)'}`);
  }
  return found;
}

test('site.css: Familientoene und Modulzuordnung folgen tokens.css, die Dark-Zwillinge sind gleich', () => {
  assert.deepEqual(colourDrift(read('assets/site.css'), APP_TOKENS()), []);
});

test('site.css: jede Modulfarbe, die eine Seite benutzt, gibt es', () => {
  const defined = new Set(siteTokenBlocks(read('assets/site.css')).light.map(([n]) => n));
  const missing = [];
  for (const page of PAGES) {
    for (const m of read(page).matchAll(/var\((--m-[a-z]+)\)/g)) {
      // --m-prose/--m-read/--m-list/--m-narrow sind Massstufen von index.html, keine Farben.
      if (/^--m-(prose|read|list|narrow)$/.test(m[1])) continue;
      if (!defined.has(m[1])) missing.push(`${page}: ${m[1]}`);
    }
  }
  assert.deepEqual([...new Set(missing)], [], 'eine leere Modulfarbe laesst die Zeile ohne Farbe - so fehlte --m-pantry schon einmal');
});

test('der Farb-Guard erkennt den Schaden, gegen den er gebaut ist', () => {
  const css = read('assets/site.css');
  const tokens = APP_TOKENS();
  assert.deepEqual(colourDrift(css, tokens), [], 'Vorbedingung: der echte Stand ist sauber');
  // Der Anlass: ein Einzelton aus der Zeit vor den Familien.
  assert.match(colourDrift(css.replace('--m-shopping: var(--f-kitchen);', '--m-shopping: #CF236F;'), tokens).join('\n'),
    /--m-shopping: #CF236F ist kein Alias/);
  // Ein Modul in der falschen Familie.
  assert.match(colourDrift(css.replace('--m-notes: var(--f-records);', '--m-notes: var(--f-work);'), tokens).join('\n'),
    /--m-notes: Seite --f-work, App --_family-records/);
  // Die App zieht einen Familienton um, die Seite nicht.
  assert.match(colourDrift(css, tokens.replace('--_family-kitchen:  #C2410C', '--_family-kitchen:  #C2410D')).join('\n'),
    /--f-kitchen \(light\)/);
  // Nur EINER der beiden Dark-Zwillinge wird nachgezogen.
  const i = css.indexOf('@media (prefers-color-scheme: dark)');
  const oneTwin = css.slice(0, i) + css.slice(i).replace('--f-people: #FB7185;', '--f-people: #F472B6;');
  const drift = colourDrift(oneTwin, tokens).join('\n');
  assert.match(drift, /--f-people \(darkMedia\)/);
  assert.match(drift, /Dark-Zwillinge weichen ab/);
});

/** Selektoren, die eine Seite in ihrem eigenen Style-Block neu anlegt, obwohl ein geteiltes Blatt sie fuehrt. */
const SHARED_SELECTORS = ['.btn', '.btn-primary', '.btn-secondary', '.nav-btn', '.code-block', '.copy-btn', '.reveal', '.reveal.vis', ':focus-visible', '.skip-link',
  // Seit Runde 2 (R3): die eine Leiste aller fuenf Seiten.
  '.topbar', '.bar-row', '.nav-logo', '.nav-logo svg', '.nav-controls',
  // Seit S2 (19): der eine Nach-oben-Knopf aller fuenf Seiten.
  '.to-top', '.to-top.show'];

function inlineStyles(html) {
  const body = stripComments(html.split(/<\/head>/)[0]);
  return (body.match(/<style\b[^>]*>[\s\S]*?<\/style>/gi) || []).map((b) => b.replace(/^<style\b[^>]*>/i, '').replace(/<\/style>$/i, ''));
}

function sharedRuleCopies(pages) {
  const found = [];
  for (const [page, html] of pages) {
    for (const css of inlineStyles(html)) {
      for (const rule of eachRule(css)) {
        for (const sel of rule.selector.split(',').map((s) => s.trim())) {
          if (SHARED_SELECTORS.includes(sel) && !rule.at.length) found.push(`${page}: ${sel}`);
        }
      }
    }
  }
  return found;
}

test('geteilte Bauteile stehen nur in site.css, und der Knopf ist eine Kapsel', () => {
  const pages = PAGES.map((p) => [p, read(p)]);
  assert.deepEqual(sharedRuleCopies(pages), [],
    'eine Seite legt ein geteiltes Bauteil neu an - genau so liefen .btn, .code-block und .reveal zwischen index und install auseinander');
  const btn = [...eachRule(read('assets/site.css'))].find((r) => r.selector === '.btn');
  assert.ok(btn, '.btn fehlt in site.css');
  assert.match(btn.body, /border-radius:\s*var\(--r-full\)/, 'die Buttonform der App ist die Kapsel (DESIGN.md, Eine-Buttonform-Regel)');
  // Gegenprobe: die alte Kopie in install.html faellt auf.
  const copy = pages.map(([p, h]) => [p, p === 'install.html' ? h.replace('</style>', '.btn { padding: 13px 24px; }\n</style>') : h]);
  assert.deepEqual(sharedRuleCopies(copy), ['install.html: .btn']);
});

/** Befunde gegen die Rechtsseiten: Zwillinge ohne eigenen Block, Impressum ohne Doppel. */
function legalSheetFindings(files, legalCss) {
  const found = [];
  const legalRules = new Map();
  for (const r of eachRule(legalCss)) {
    const key = `${r.at.join(' ')}|${r.selector}`;
    for (const [n, v] of declarations(r.body)) legalRules.set(`${key}|${n}`, v);
  }
  for (const [page, html] of Object.entries(files)) {
    if (!/<link rel="stylesheet" href="assets\/legal\.css">/.test(html)) found.push(`${page}: laedt assets/legal.css nicht`);
    const styles = inlineStyles(html);
    if (TWINS.includes(page) && styles.length) found.push(`${page}: traegt wieder einen eigenen Style-Block`);
    for (const css of styles) {
      for (const r of eachRule(css)) {
        const key = `${r.at.join(' ')}|${r.selector}`;
        for (const [n, v] of declarations(r.body)) {
          if (legalRules.get(`${key}|${n}`) === v) found.push(`${page}: ${r.selector} { ${n}: ${v} } steht schon in legal.css`);
        }
      }
    }
  }
  return found;
}

test('die Rechtsseiten teilen legal.css; die Zwillinge tragen keine eigene Kopie', () => {
  const files = Object.fromEntries(['privacy.html', 'datenschutz.html', 'impressum.html'].map((p) => [p, read(p)]));
  assert.deepEqual(legalSheetFindings(files, read('assets/legal.css')), []);
});

test('der legal.css-Guard erkennt den Schaden, gegen den er gebaut ist', () => {
  const files = Object.fromEntries(['privacy.html', 'datenschutz.html', 'impressum.html'].map((p) => [p, read(p)]));
  const legal = read('assets/legal.css');
  // Der Anlass: ein Zwilling bekommt seinen Block zurueck.
  const back = { ...files, 'privacy.html': files['privacy.html'].replace('</head>', '<style>.toc { padding: 0; }</style>\n</head>') };
  assert.match(legalSheetFindings(back, legal).join('\n'), /privacy\.html: traegt wieder einen eigenen Style-Block/);
  // Das Impressum kopiert eine geteilte Regel zurueck (der Wert ist der aus
  // legal.css - seit S8 in rem statt px).
  const dup = { ...files, 'impressum.html': files['impressum.html'].replace('</style>', 'h2 { font-size: 1.25rem; }\n</style>') };
  assert.match(legalSheetFindings(dup, legal).join('\n'), /impressum\.html: h2 \{ font-size: 1\.25rem \}/);
  // Ein Rechtstext laedt das geteilte Blatt nicht mehr.
  const unlinked = { ...files, 'datenschutz.html': files['datenschutz.html'].replace('<link rel="stylesheet" href="assets/legal.css">', '') };
  assert.match(legalSheetFindings(unlinked, legal).join('\n'), /datenschutz\.html: laedt assets\/legal\.css nicht/);
});


// ── (13) Bedienung und Laden ─────────────────────────────────────────────────

/**
 * Transitionen nennen, was sie bewegen, und das ist nie Layout.
 *
 * `transition: all` animiert jede Eigenschaft, die sich je aendert - auch die,
 * die spaeter jemand dazuschreibt, und auch `width`/`padding` beim Hover, was
 * pro Bild ein Layout kostet. Stand bis 2026-09-29 an den Tab-Knoepfen von
 * install.html (in den Rechtsseiten war es schon weg). Eine Kurzform ohne
 * Eigenschaft (`transition: .2s`) ist dasselbe `all`, nur unsichtbar, und
 * zaehlt deshalb mit. Dazu die Layout-Eigenschaften selbst: die
 * Fortschrittslinie der Landing animierte `width` bei jedem Scrollereignis.
 */
const LAYOUT_PROPS = /^(?:width|height|min-width|max-width|min-height|max-height|top|right|bottom|left|inset|margin(?:-\w+)?|padding(?:-\w+)?|font-size|line-height|flex-basis|grid-template-\w+)$/;

function transitionFindings(sheets) {
  const found = [];
  for (const { where, css } of sheets) {
    for (const rule of eachRule(css)) {
      for (const [name, value] of declarations(rule.body)) {
        if (name !== 'transition' && name !== 'transition-property') continue;
        if (value === 'none') continue;
        for (const seg of value.split(/,(?![^(]*\))/)) {
          const first = seg.trim().split(/\s+/)[0];
          const prop = name === 'transition-property' ? seg.trim() : first;
          if (prop === 'all' || /^[\d.]+m?s$/.test(prop) || /^(?:ease|linear|cubic-bezier|var)\b/.test(prop)) {
            found.push(`${where}: ${rule.selector} { ${name}: ${value} } - ohne benannte Eigenschaft`);
          } else if (LAYOUT_PROPS.test(prop)) {
            found.push(`${where}: ${rule.selector} { ${name}: ${value} } - animiert Layout (${prop})`);
          }
        }
      }
    }
  }
  return found;
}

test('docs: jede Transition nennt ihre Eigenschaften, und keine davon ist Layout', () => {
  assert.deepEqual(transitionFindings(docsStylesheets()), []);
});

test('der Transitions-Guard erkennt den Schaden, gegen den er gebaut ist', () => {
  const sheet = (css) => [{ where: 'probe', css }];
  assert.equal(transitionFindings(sheet('.tab-btn { transition: all .18s var(--ease-out); }')).length, 1);
  assert.equal(transitionFindings(sheet('.x { transition: .2s ease; }')).length, 1);
  assert.equal(transitionFindings(sheet('.x { transition-property: all; }')).length, 1);
  assert.equal(transitionFindings(sheet('.nav-progress span { transition: width .1s linear; }')).length, 1);
  assert.equal(transitionFindings(sheet('.x { transition: opacity .2s, margin-top .2s; }')).length, 1);
  // Erlaubt: benannte, nicht-layoutende Eigenschaften, auch mit cubic-bezier(…, …).
  assert.deepEqual(transitionFindings(sheet('.x { transition: transform .2s cubic-bezier(0.2, 0, 0, 1), opacity .2s; } .y { transition: none; }')), []);
});

/**
 * Ein Link im Satz ist unterstrichen - als Grundregel der Seite, nicht als
 * Ausnahme je Absatz. axe `link-in-text-block` (SC 1.4.1) meldete bis
 * 2026-09-29 drei Links, die sich nur durch die Farbe vom Satz abhoben, weil
 * index.html und install.html `a { text-decoration: none }` setzten und sich
 * jeder Textlink den Strich selbst holen musste. Die Rechtsseiten hatten die
 * richtige Grundregel schon.
 */
function baseLinkDecoration(css) {
  const rule = [...eachRule(css)].find((r) => r.selector === 'a' && !r.at.length);
  return rule ? (declarations(rule.body).find(([n]) => n === 'text-decoration') || [])[1] || '' : null;
}

test('docs: die Grundregel fuer Links unterstreicht', () => {
  const bases = {
    'index.html': inlineStyles(read('index.html')).map(baseLinkDecoration).find((v) => v !== null),
    'install.html': inlineStyles(read('install.html')).map(baseLinkDecoration).find((v) => v !== null),
    'assets/legal.css': baseLinkDecoration(read('assets/legal.css')),
  };
  for (const [where, deco] of Object.entries(bases)) {
    assert.ok(deco !== undefined && deco !== null, `${where}: keine Grundregel \`a { … }\` gefunden - Muster veraltet?`);
    assert.match(deco, /underline/, `${where}: \`a\` ist nicht unterstrichen - Textlinks unterscheiden sich dann nur durch die Farbe (SC 1.4.1)`);
  }
  // Gegenprobe: die alte Grundregel faellt auf.
  assert.equal(baseLinkDecoration('a { color: var(--accent); text-decoration: none; }'), 'none');
});

/**
 * Jedes Tag, das aufgeht, geht wieder zu - nicht nur `div` (dafuer steht (6)).
 * Anlass: in der Outbound-Zeile schloss ein `</span>` hinter `</details>` die
 * Klammer um Text UND Belegslinks zu frueh. Die beiden Links wurden dadurch
 * eigene Flex-Kinder der Zeile, und mobil lief der Satz daneben in einer
 * 66px-Spalte, ein Wort pro Zeile - im Markup ein einziges Zeichenpaar, im
 * Browser klaglos repariert und von keiner Ueberlauf- oder Konsolenpruefung
 * gesehen. Gezaehlt wird im maskierten Markup (ohne Kommentare, Skripte,
 * Stile), damit die Woerterbuecher mit ihrem `<code>`/`<a>` nicht mitzaehlen.
 */
const BALANCED_TAGS = ['span', 'a', 'p', 'b', 'em', 'code', 'li', 'ul', 'ol', 'details', 'summary', 'nav', 'header', 'main', 'footer', 'figure', 'figcaption', 'button', 'dl', 'dt', 'dd', 'table', 'tr', 'td', 'th'];

function tagBalance(html) {
  const masked = maskNonMarkup(html);
  const off = {};
  for (const t of BALANCED_TAGS) {
    const open = (masked.match(new RegExp(`<${t}\\b`, 'gi')) || []).length;
    const close = (masked.match(new RegExp(`</${t}\\s*>`, 'gi')) || []).length;
    if (open !== close) off[t] = `${open} auf, ${close} zu`;
  }
  return off;
}

for (const page of PAGES) {
  test(`${page}: jedes Tag, das aufgeht, geht wieder zu`, () => {
    assert.deepEqual(tagBalance(read(page)), {});
  });
}

test('der Tag-Bilanz-Guard erkennt den Schaden, gegen den er gebaut ist', () => {
  const html = read('index.html');
  const damaged = html.replace('</details> <a class="tb-proof"', '</details></span> <a class="tb-proof"');
  assert.notEqual(damaged, html, 'Anlass-Stelle nicht gefunden - Gegenprobe veraltet?');
  assert.deepEqual(tagBalance(damaged), { span: tagBalance(damaged).span });
  assert.match(tagBalance(damaged).span, /auf/);
  // Ein </span> in einem Woerterbuchwert zaehlt nicht: Skripte sind maskiert.
  assert.deepEqual(tagBalance(html.replace("cta_install:'Install Yuvomi'", "cta_install:'</span>Install Yuvomi'")), {});
});

/**
 * Das Sprungmenue schliesst per Escape und wenn der Fokus es verlaesst.
 * <details> kann beides NICHT von sich aus; der Kommentar im Skript behauptete
 * es fuer Escape bis 2026-09-29, gemessen blieb das Menue offen. Geprueft wird
 * der Block, der am Menue haengt - nicht irgendein 'Escape' in der Datei.
 */
function navJumpBlock(html) {
  const i = html.indexOf("getElementById('navJump'); if (!d) return;");
  if (i < 0) return '';
  return html.slice(i, html.indexOf('})();', i));
}

function navJumpFindings(html) {
  const block = navJumpBlock(html);
  if (!block) return ['kein Skriptblock am #navJump gefunden'];
  const found = [];
  const esc = block.match(/addEventListener\('keydown',[\s\S]*?\n {4}\}\);/);
  if (!esc || !/'Escape'/.test(esc[0])) found.push('kein keydown-Handler mit Escape am Menue');
  else {
    if (!/removeAttribute\('open'\)|\.open\s*=\s*false/.test(esc[0])) found.push('Escape schliesst das Menue nicht');
    if (!/\.focus\(\)/.test(esc[0])) found.push('Escape gibt den Fokus nicht an das summary zurueck');
  }
  const out = block.match(/addEventListener\('focusout',[\s\S]*?\n {4}\}\);/);
  if (!out || !/relatedTarget/.test(out[0]) || !/removeAttribute\('open'\)/.test(out[0])) found.push('kein focusout-Handler, der beim Wegfokussieren schliesst');
  return found;
}

test('index.html: das Sprungmenue schliesst per Escape und beim Wegfokussieren', () => {
  assert.deepEqual(navJumpFindings(read('index.html')), []);
});

test('der Sprungmenue-Guard erkennt den Schaden, gegen den er gebaut ist', () => {
  const html = read('index.html');
  const noEsc = html.replace(/ {4}d\.addEventListener\('keydown',[\s\S]*?\n {4}\}\);\n/, '');
  assert.notEqual(noEsc, html);
  assert.deepEqual(navJumpFindings(noEsc), ['kein keydown-Handler mit Escape am Menue']);
  const noBlur = html.replace(/ {4}d\.addEventListener\('focusout',[\s\S]*?\n {4}\}\);\n/, '');
  assert.notEqual(noBlur, html);
  assert.deepEqual(navJumpFindings(noBlur), ['kein focusout-Handler, der beim Wegfokussieren schliesst']);
  // Ein Escape anderswo in der Datei rettet das Menue nicht.
  assert.deepEqual(navJumpFindings(noEsc + "\n<script>addEventListener('keydown', function(e){ if (e.key === 'Escape') x.focus(); });</script>"),
    ['kein keydown-Handler mit Escape am Menue']);
});

/**
 * Das LCP-Bild: Vorrang beim Laden und Platz, bevor es da ist.
 *
 * Es hat kein `src` im Markup (das Inline-Skript waehlt Theme, Sprache und
 * Breite), der Preload-Scanner sieht es also nicht - `fetchpriority="high"` ist
 * das Einzige, was ihm den Vorrang vor den Galerie-Aufnahmen gibt. Den Platz
 * reservieren die Attribute fuer die Desktopaufnahme und unter der Schwelle,
 * an der das Skript auf die Hochformat-Aufnahme tauscht, --ar-phone. Bis
 * 2026-09-29 standen 900x675 fuer beide, und das Telefon rechnete bis zum
 * Laden mit einem Querformat.
 */
function heroFindings(html) {
  const found = [];
  const img = (html.match(/<img\b[^>]*\bid="heroShot"[^>]*>/) || [])[0];
  if (!img) return ['kein <img id="heroShot">'];
  if (!/\bfetchpriority="high"/.test(img)) found.push('heroShot ohne fetchpriority="high"');
  if (/\bloading="lazy"/.test(img)) found.push('heroShot ist lazy');
  const w = +(img.match(/\bwidth="(\d+)"/) || [])[1];
  const h = +(img.match(/\bheight="(\d+)"/) || [])[1];
  const web = (img.match(/\bdata-light="([^"]+)"/) || [])[1];
  if (!w || !h || !web) found.push('heroShot ohne width/height/data-light');
  else {
    const src = pngSize(resolve(DOCS, web));
    if (Math.abs(w / h - src.w / src.h) > 0.01) found.push(`heroShot ${w}x${h} passt nicht zur Desktopaufnahme ${src.w}x${src.h}`);
  }
  // Seit S7 waehlt das Kopfskript die Aufnahme (und startet sie als Preload);
  // die Schwelle steht dort.
  const bp = (heroHeadScript(html).match(/matchMedia\('\(max-width: ?(\d+)px\)'\)/) || [])[1];
  if (!bp) found.push('Bildtausch-Schwelle im Kopfskript nicht gefunden');
  const rule = inlineStyles(html).flatMap((css) => [...eachRule(css)])
    .find((r) => r.selector === '.hero-frame img' && r.at.some((a) => a.replace(/\s+/g, '') === `@media(max-width:${bp}px)`));
  if (!rule || !/aspect-ratio:\s*var\(--ar-phone\)/.test(rule.body)) found.push(`kein .hero-frame img { aspect-ratio: var(--ar-phone) } unter max-width:${bp}px`);
  // Ohne src und ohne JS bleibt das Bild ein leerer Kasten mit Alt-Text ueber
  // der <noscript>-Kopie (gemessen 2026-09-29: 519x389px bei 1440). Es muss
  // dann weichen, und die noscript-Kopie muss es geben.
  if (!/\bsrc=/.test(img)) {
    const hide = inlineStyles(html).flatMap((css) => [...eachRule(css)])
      // Seit Runde 2 (R3) deckt eine allgemeine Regel jede Aufnahme ohne src;
      // heroShot traegt .sc, faellt also auch darunter.
      .find((r) => r.at.length === 0 && r.selector.split(',').map((x) => x.trim())
        .some((x) => x === 'html:not(.js) #heroShot' || (x === 'html:not(.js) img.sc:not([src])' && /\bclass="sc\b/.test(img))));
    if (!hide || !/display:\s*none/.test(hide.body)) found.push('heroShot ohne src steht ohne JS als leerer Kasten (html:not(.js) #heroShot { display: none } fehlt)');
    if (!/id="heroShot">\s*<script>[\s\S]*?<\/script>\s*<noscript><img\b[^>]*\bsrc="/.test(html)) found.push('heroShot ohne <noscript>-Kopie mit src');
  }
  return found;
}

/** Das Kopfskript, das die Hero-Aufnahme waehlt (S7), oder ''. */
function heroHeadScript(html) {
  const head = html.slice(0, html.indexOf('</head>'));
  return [...head.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\b[^>]*>/gi)].map((m) => m[1]).find((js) => /YuvomiHero/.test(js)) || '';
}

/**
 * Die Hero-Aufnahme in der Schaerfe ihres Rahmens (S7). Bis dahin schrieb das
 * Inline-Skript Dichte-Deskriptoren ("@1x.webp 1x, .webp 2x"): ein Schirm mit
 * DPR 1 nahm die 700px-Datei fuer den 1150px-Rahmen (gemessen 0,61 der
 * noetigen Pixel), waehrend die Galerie laengst nach Breite waehlte. Jetzt:
 * Breiten-Deskriptoren mit sizes, gewaehlt im Kopfskript und dort als Preload
 * gestartet (das <img> steht rund 30 KB komprimiert hinter dem Anfang), und
 * dieselben Werte am Bild - sonst waehlte applyShots() spaeter anders und
 * holte eine zweite Datei. Die Pfade im Kopfskript muessen die des Bildes sein.
 */
function heroDeliveryFindings(html) {
  const found = [];
  const img = (html.match(/<img\b[^>]*\bid="heroShot"[^>]*>/) || [])[0] || '';
  const inline = (html.match(/id="heroShot">\s*<script>([\s\S]*?)<\/script>/) || [])[1] || '';
  const noscript = (html.match(/id="heroShot">\s*<script>[\s\S]*?<\/script>\s*<noscript>([\s\S]*?)<\/noscript>/) || [])[1] || '';
  const head = heroHeadScript(html);
  if (!head) return ['kein Kopfskript waehlt die Hero-Aufnahme (window.YuvomiHero)'];
  for (const [where, code] of [['Kopfskript', head], ['Inline-Skript am Bild', inline], ['noscript-Kopie', noscript]]) {
    if (/\b[12]x\b['"]|\s[12]x,|\s[12]x"/.test(code)) found.push(`Hero: Dichte-Deskriptoren (1x/2x) im ${where}`);
  }
  if (!/\+ ?' ' ?\+ ?w\[0\] ?\+ ?'w, '/.test(head) || !/w\[1\] ?\+ ?'w'/.test(head)) found.push('Hero: das Kopfskript schreibt keine Breiten-Deskriptoren (…w)');
  if (!/'@2400\.webp'\) ?\+ ?' ' ?\+ ?w\[2\] ?\+ ?'w'/.test(head)) found.push('Hero: das Kopfskript bietet die 2400er-Stufe nicht per Breiten-Deskriptor an');
  if (!/rel = 'preload'/.test(head) || !/imagesrcset/.test(head) || !/imagesizes/.test(head)) found.push('Hero: kein Preload mit imagesrcset/imagesizes im Kopfskript');
  if (!/i\.sizes ?= ?H\.sizes/.test(inline) || !/i\.srcset ?= ?H\.srcset/.test(inline)) found.push('Hero: das Inline-Skript uebernimmt srcset/sizes des Kopfskripts nicht');
  const sizes = (head.match(/sizes: '([^']+)'/) || [])[1];
  const dataSizes = (img.match(/\bdata-sizes="([^"]+)"/) || [])[1];
  if (!sizes || sizes !== dataSizes) found.push(`Hero: sizes im Kopfskript (${sizes}) und data-sizes am Bild (${dataSizes}) weichen ab`);
  const stem = (head.match(/base = '(screenshots\/[^']+-)' \+/) || [])[1];
  for (const [attr, file] of [['data-light', 'light-web'], ['data-dark', 'dark-web'], ['data-light-m', 'light-mobile'], ['data-dark-m', 'dark-mobile']]) {
    const v = (img.match(new RegExp(`\\b${attr}="([^"]+)"`)) || [])[1];
    if (!stem || v !== `${stem}${file}.png`) found.push(`Hero: ${attr}="${v}" passt nicht zum Pfad im Kopfskript (${stem}${file}.png)`);
  }
  if (!/\bsrcset="[^"]*\b700w, [^"]*\b1400w, [^"]*@2400\.webp 2400w"/.test(noscript) || !/\bsizes="/.test(noscript)) found.push('Hero: noscript-Kopie ohne Breiten-srcset und sizes');
  return found;
}

test('index.html: die Hero-Aufnahme waehlt nach Breite, frueh und genau einmal', () => {
  assert.deepEqual(heroDeliveryFindings(read('index.html')), []);
});

test('der Hero-Schaerfe-Guard erkennt den Schaden, gegen den er gebaut ist', () => {
  const html = read('index.html');
  // Der Stand vor S7: Dichte-Deskriptoren im Inline-Skript, kein Kopfskript.
  const old = html.replace(/<script>\(function\(i,H\)[\s\S]*?<\/script>/, "<script>document.getElementById('heroShot')&&(function(i){var p='x.png';i.srcset=p.replace(/\\.png$/,'@1x.webp')+' 1x, '+p.replace(/\\.png$/,'.webp')+' 2x';})(document.getElementById('heroShot'));</script>");
  assert.notEqual(old, html);
  assert.ok(heroDeliveryFindings(old).some((f) => /Dichte-Deskriptoren \(1x\/2x\) im Inline-Skript/.test(f)));
  assert.ok(heroDeliveryFindings(old).some((f) => /uebernimmt srcset\/sizes/.test(f)));
  const noHead = html.replace(/window\.YuvomiHero = hero;/, '').replace(/YuvomiHero/g, 'Other');
  assert.deepEqual(heroDeliveryFindings(noHead), ['kein Kopfskript waehlt die Hero-Aufnahme (window.YuvomiHero)']);
  const drift = html.replace('data-sizes="(max-width: 569px)', 'data-sizes="(max-width: 570px)');
  assert.notEqual(drift, html);
  assert.ok(heroDeliveryFindings(drift).some((f) => /weichen ab/.test(f)));
  const renamed = html.replace('data-dark-m="screenshots/dashboard-dark-mobile.png"', 'data-dark-m="screenshots/home-dark-mobile.png"');
  assert.ok(heroDeliveryFindings(renamed).some((f) => /data-dark-m=.*passt nicht/.test(f)));
});

test('index.html: das LCP-Bild hat Vorrang und reservierten Platz in beiden Formaten', () => {
  assert.deepEqual(heroFindings(read('index.html')), []);
});

test('der LCP-Guard erkennt den Schaden, gegen den er gebaut ist', () => {
  const html = read('index.html');
  assert.deepEqual(heroFindings(html.replace(' fetchpriority="high"', '')), ['heroShot ohne fetchpriority="high"']);
  assert.deepEqual(heroFindings(html.replace('width="1400" height="1050" loading="eager"', 'width="1050" height="1400" loading="eager"')),
    ['heroShot 1050x1400 passt nicht zur Desktopaufnahme 2752x2064']);
  const noPhone = html.replace('.hero-frame img { aspect-ratio: var(--ar-phone);', '.hero-frame img {');
  assert.notEqual(noPhone, html);
  assert.deepEqual(heroFindings(noPhone), ['kein .hero-frame img { aspect-ratio: var(--ar-phone) } unter max-width:860px']);
  const noJsBox = html.replace('html:not(.js) #heroShot, html:not(.js) img.sc:not([src]) { display: none; }', '');
  assert.notEqual(noJsBox, html);
  assert.deepEqual(heroFindings(noJsBox), ['heroShot ohne src steht ohne JS als leerer Kasten (html:not(.js) #heroShot { display: none } fehlt)']);
});

/**
 * Deutsch vor dem ersten Bild. Das Woerterbuch stand bis 2026-09-29 im Skript
 * am Dateiende; auf einer langsamen Leitung malte die Seite bis dahin englisch
 * und sprang beim Tausch (CLS 0.068 mobil). Jetzt: das Kopfskript markiert eine
 * deutsche Sitzung (`i18n-wait`), das Woerterbuch steht hinter dem ersten
 * Bildschirm und VOR der ersten Sektion, uebersetzt dort und nimmt die Marke
 * wieder ab; die CSS-Regel dazu hat einen Notausgang (Animation auf
 * `visibility`), falls das Skript ausfaellt.
 */
function earlyLangFindings(html) {
  const found = [];
  const head = html.split('</head>')[0];
  const headScripts = (head.match(/<script>[\s\S]*?<\/script>/gi) || []).join('\n');
  if (!/classList\.add\('i18n-wait'\)/.test(headScripts)) found.push('Kopfskript setzt i18n-wait nicht');
  if (!/classList\.add\('js'\)/.test(headScripts)) found.push('Kopfskript setzt js nicht');
  const dict = html.search(/\n\s*var T = \{\n/);
  const proof = html.indexOf('<div class="proof">');
  const firstSection = html.indexOf('<section');
  if (dict < 0) found.push('Woerterbuch nicht gefunden');
  else if (!(proof > 0 && dict > proof && dict < firstSection)) found.push('Woerterbuch steht nicht zwischen Proof-Leiste und erster Sektion');
  if ((html.match(/\n\s*var T = \{\n/g) || []).length > 1) found.push('Woerterbuch doppelt');
  const early = html.slice(dict, html.indexOf('</script>', dict));
  if (!/classList\.remove\('i18n-wait'\)/.test(early)) found.push('fruehes Skript nimmt i18n-wait nicht ab');
  const waitRule = inlineStyles(html).flatMap((css) => [...eachRule(css)]).find((r) => /html\.i18n-wait/.test(r.selector));
  if (!waitRule || !/visibility:\s*hidden/.test(waitRule.body) || !/animation:/.test(waitRule.body)) found.push('i18n-wait-Regel ohne Notausgang');
  return found;
}

test('index.html: die deutsche Fassung steht vor dem ersten Bild', () => {
  assert.deepEqual(earlyLangFindings(read('index.html')), []);
});

test('der Frueh-Sprache-Guard erkennt den Schaden, gegen den er gebaut ist', () => {
  const html = read('index.html');
  // Das Woerterbuch wandert zurueck ans Dateiende.
  const start = html.search(/\n\s*var T = \{\n/);
  const end = html.indexOf('\n  };\n', start) + 5;
  const dict = html.slice(start, end);
  const moved = html.replace(dict, '').replace("<script>\n(function(){\n  'use strict';", `<script>\n(function(){\n  'use strict';${dict}`);
  assert.notEqual(moved, html);
  // Beide Befunde: die Lage, und dass die Marke dort niemand mehr abnimmt.
  assert.deepEqual(earlyLangFindings(moved), ['Woerterbuch steht nicht zwischen Proof-Leiste und erster Sektion', 'fruehes Skript nimmt i18n-wait nicht ab']);
  // Der Notausgang faellt weg.
  const noExit = html.replace(/visibility: hidden; animation: i18n-failsafe 0s 3s forwards;/, 'visibility: hidden;');
  assert.notEqual(noExit, html);
  assert.deepEqual(earlyLangFindings(noExit), ['i18n-wait-Regel ohne Notausgang']);
});

/* ---------------------------------------------------------------------------
 * (14) Suchmaschinen, Symbole und Belege (2026-09-29).
 *
 * Was die Seite Maschinen und Lesern ueber sich sagt, haengt an einer Quelle:
 * die strukturierten Daten an LICENSE, dem Build-Workflow und dem canonical,
 * die Sitemap an der Seitenliste, jedes Symbol an einer Datei, die es gibt,
 * die Beschreibung an beiden Sprachen, und jeder Beleg-Link an einem Ziel, das
 * die Aussage wirklich belegt. Anlass: "0 trackers" verlinkte die
 * Datenschutzerklaerung der WEBSITE (belegt nichts ueber die App), "Read the
 * server source" eine Einzeldatei ohne zu sagen, welche, und die deutsche
 * Seite trug die englische meta description.
 * ------------------------------------------------------------------------- */

const SITE = 'https://yuvomi.cloud/';
const REPO_BLOB = 'https://github.com/ulsklyc/yuvomi/blob/main/';

function canonicalOf(html) {
  return (html.match(/<link rel="canonical" href="([^"]+)">/) || [])[1] || null;
}

/** Alle ld+json-Bloecke einer Seite, geparst (ein Parse-Fehler ist ein Befund). */
function jsonLdBlocks(html) {
  return [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => {
    try { return JSON.parse(m[1]); } catch (e) { return { parseError: e.message }; }
  });
}

/** Architekturen, fuer die der Build-Workflow das Image baut (`linux/amd64` -> `amd64`). */
function builtArchitectures() {
  const wf = repo('.github/workflows/docker-publish.yml');
  const line = (wf.match(/^\s*platforms:\s*(.+)$/m) || [])[1] || '';
  return new Set(line.split(',').map((p) => p.trim().replace(/^linux\//, '')).filter(Boolean));
}

const ARCH_WORDS = /\b(amd64|arm64|armv6|armv7|arm\/v7|386|ppc64le|s390x|riscv64|x86_64|aarch64)\b/g;

/** Architekturnamen in einem Text, die der Workflow nicht baut. */
function unbuiltArchitectures(text, built) {
  return [...new Set([...text.matchAll(ARCH_WORDS)].map((m) => m[1]))].filter((a) => !built.has(a));
}

function jsonLdFindings(html, meta) {
  const found = [];
  const blocks = jsonLdBlocks(html);
  if (blocks.length !== 1) return [`${blocks.length} ld+json-Bloecke statt einem`];
  const ld = blocks[0];
  if (ld.parseError) return [`ld+json nicht parsebar: ${ld.parseError}`];
  if (ld['@context'] !== 'https://schema.org' || ld['@type'] !== 'SoftwareApplication') found.push('kein schema.org SoftwareApplication');
  if (ld.url !== canonicalOf(html)) found.push(`url ${ld.url} ist nicht das canonical ${canonicalOf(html)}`);
  const desc = (html.match(/<meta name="description" content="([^"]+)">/) || [])[1];
  if (ld.description !== decode(desc || '')) found.push('description weicht von der meta description ab');
  if (!ld.image?.startsWith(SITE) || !existsSync(resolve(DOCS, ld.image.slice(SITE.length)))) found.push(`image ${ld.image} ist keine Datei in docs/`);
  if (!ld.license?.startsWith(REPO_BLOB)) found.push(`license ${ld.license} zeigt nicht ins Repository`);
  else {
    const lic = resolve(ROOT, ld.license.slice(REPO_BLOB.length));
    if (!existsSync(lic)) found.push(`license ${ld.license}: Datei fehlt`);
    else if (!/^MIT License/.test(readFileSync(lic, 'utf8')) || !/MIT/.test(html.split('</head>')[1] || '')) found.push('Lizenz ist nicht die MIT-Lizenz, die die Seite nennt');
  }
  if (ld.offers?.price !== '0' || !ld.offers?.priceCurrency) found.push('offers ohne Preis 0 samt Waehrung');
  const archs = [...(ld.operatingSystem || '').matchAll(ARCH_WORDS)].map((m) => m[1]);
  if (!archs.length) found.push('operatingSystem nennt keine Architektur');
  const unbuilt = unbuiltArchitectures(ld.operatingSystem || '', meta.built);
  if (unbuilt.length) found.push(`operatingSystem nennt ungebaute Architektur: ${unbuilt.join(', ')}`);
  const missing = [...meta.built].filter((a) => !archs.includes(a));
  if (missing.length) found.push(`operatingSystem verschweigt gebaute Architektur: ${missing.join(', ')}`);
  return found;
}

test('index.html: die strukturierten Daten sind gueltiges JSON und haengen an ihren Quellen', () => {
  const built = builtArchitectures();
  assert.ok(built.size >= 1, 'platforms in docker-publish.yml nicht gefunden - Muster veraltet?');
  assert.deepEqual(jsonLdFindings(read('index.html'), { built }), []);
});

test('index.html: jede Architektur im Image-Eintrag baut der Workflow', () => {
  const html = read('index.html');
  const built = builtArchitectures();
  for (const [lang, text] of bothLangs(html, 'tb_image_v')) {
    assert.deepEqual(unbuiltArchitectures(text, built), [], `tb_image_v (${lang}) nennt eine Architektur, die kein Image hat`);
  }
});

/** Symbol-Links eines Kopfs: [rel, href, type/sizes] plus ob die Datei existiert. */
function iconFindings(html) {
  const found = [];
  const links = [...html.matchAll(/<link rel="(icon|apple-touch-icon)"([^>]*)>/g)].map((m) => ({
    rel: m[1], href: (m[2].match(/href="([^"]+)"/) || [])[1], attrs: m[2],
  }));
  const want = [
    ['icon', /type="image\/png"/, 'PNG-Favicon'],
    ['icon', /type="image\/svg\+xml"/, 'SVG-Favicon'],
    ['apple-touch-icon', /./, 'apple-touch-icon'],
  ];
  for (const [rel, attr, name] of want) {
    if (!links.some((l) => l.rel === rel && attr.test(l.attrs))) found.push(`${name} fehlt`);
  }
  for (const l of links) if (!l.href || !existsSync(resolve(DOCS, l.href))) found.push(`${l.href}: Datei fehlt in docs/`);
  return found;
}

for (const page of PAGES) {
  test(`${page}: Favicon (PNG, SVG) und apple-touch-icon sind verlinkt und existieren`, () => {
    assert.deepEqual(iconFindings(read(page)), []);
  });
}

test('docs: die Symbol-PNGs haben die Groesse, die ihr Name und ihre Rolle verlangen', () => {
  assert.deepEqual(pngSize(resolve(DOCS, 'apple-touch-icon.png')), { w: 180, h: 180 });
  const sized = read('index.html').match(/<link rel="icon" type="image\/png" sizes="(\d+)x(\d+)" href="([^"]+)">/);
  assert.ok(sized, 'PNG-Favicon ohne sizes-Angabe');
  assert.deepEqual(pngSize(resolve(DOCS, sized[3])), { w: Number(sized[1]), h: Number(sized[2]) });
});

/** Differenz zwischen Sitemap und den Seiten (je canonical), plus robots.txt. */
function sitemapFindings(sitemap, robots, pages) {
  const found = [];
  if (!/^<\?xml version="1\.0" encoding="UTF-8"\?>/.test(sitemap)) found.push('Sitemap ohne XML-Deklaration');
  if (!/<urlset xmlns="http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9">[\s\S]*<\/urlset>\s*$/.test(sitemap)) found.push('Sitemap ohne urlset');
  const opened = (sitemap.match(/<url>/g) || []).length;
  const closed = (sitemap.match(/<\/url>/g) || []).length;
  if (opened !== closed) found.push(`<url> ${opened}x geoeffnet, ${closed}x geschlossen`);
  const locs = [...stripComments(sitemap).matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  const canon = pages.map(([p, html]) => [p, canonicalOf(html)]);
  for (const [p, c] of canon) if (!locs.includes(c)) found.push(`${p} (${c}) fehlt in der Sitemap`);
  for (const l of locs) if (!canon.some(([, c]) => c === l)) found.push(`${l} steht in der Sitemap, ist aber keine Seite`);
  if (!robots.split('\n').some((line) => line.trim() === `Sitemap: ${SITE}sitemap.xml`)) found.push('robots.txt ohne Sitemap-Zeile');
  return found;
}

test('docs: die Sitemap nennt jede Seite unter ihrem canonical, robots.txt nennt die Sitemap', () => {
  const htmlFiles = readdirSync(DOCS).filter((f) => f.endsWith('.html')).sort();
  assert.deepEqual(htmlFiles, [...PAGES].sort(), 'eine HTML-Seite in docs/, die PAGES (und damit die Sitemap-Pruefung) nicht kennt');
  assert.deepEqual(sitemapFindings(read('sitemap.xml'), read('robots.txt'), PAGES.map((p) => [p, read(p)])), []);
});

/** Die meta description: Markup == T.en, T.de vorhanden und anders, und das Skript setzt sie. */
function metaDescFindings(html) {
  const found = [];
  const markup = decode((html.match(/<meta name="description" content="([^"]+)">/) || [])[1] || '');
  const en = dictValue(dictBlock(html, 'en'), 'meta_desc');
  const de = dictValue(dictBlock(html, 'de'), 'meta_desc');
  if (en === null || de === null) return ['meta_desc fehlt in einem Woerterbuch'];
  if (unescapeJs(en) !== markup) found.push('meta description im Markup ist nicht T.en.meta_desc');
  if (unescapeJs(de) === unescapeJs(en)) found.push('T.de.meta_desc ist die englische Fassung');
  if (!/querySelector\('meta\[name="description"\]'\)\.setAttribute\('content', s\.meta_desc\)/.test(html)) found.push('kein Skript setzt die meta description');
  return found;
}

for (const page of ['index.html', 'install.html']) {
  test(`${page}: die meta description folgt der Sprache`, () => {
    assert.deepEqual(metaDescFindings(read(page)), []);
  });
}

/**
 * Beleg-Links: "0 trackers" fuehrt auf die vollstaendige Outbound-Liste der
 * README (je Sprache), der Quelltext-Link auf die Datei, die die
 * Versionspruefung wirklich macht.
 */
function proofLinkFindings(html) {
  const found = [];
  const proof = html.match(/<a class="pi proof-link"([^>]*)>/);
  if (!proof) return ['"0 trackers"-Link nicht gefunden'];
  const readmes = { en: ['README.md', /\*\*Outbound\*\*/], de: ['README.de.md', /\*\*Nach außen\*\*/] };
  for (const [lang, [file, item]] of Object.entries(readmes)) {
    const href = (proof[1].match(new RegExp(`data-href-${lang}="([^"]+)"`)) || [])[1] || '';
    const m = href.match(/^https:\/\/github\.com\/ulsklyc\/yuvomi(?:\/blob\/main\/([\w.-]+))?#([\w-]+)$/);
    if (!m) { found.push(`${lang}: ${href || 'kein data-href'} zeigt nicht in eine README`); continue; }
    if ((m[1] || 'README.md') !== file) { found.push(`${lang}: ${href} ist nicht ${file}`); continue; }
    const md = repo(file);
    if (!markdownAnchors(md).has(m[2])) { found.push(`${lang}: Anker #${m[2]} fehlt in ${file}`); continue; }
    const section = md.split(/^## /m).find((s) => githubSlug(s.split('\n')[0]) === m[2]) || '';
    if (!item.test(section)) found.push(`${lang}: Abschnitt #${m[2]} in ${file} fuehrt die Outbound-Liste nicht`);
  }
  const code = html.match(/<a class="tb-proof" href="([^"]+)" data-t="tb_out_code">/);
  if (!code) found.push('Quelltext-Link nicht gefunden');
  else if (!code[1].startsWith(REPO_BLOB)) found.push(`${code[1]} zeigt nicht ins Repository`);
  else {
    const file = resolve(ROOT, code[1].slice(REPO_BLOB.length));
    if (!existsSync(file) || !/api\.github\.com\/repos\/ulsklyc\/yuvomi\/releases/.test(readFileSync(file, 'utf8'))) {
      found.push(`${code[1]} enthaelt die Versionspruefung nicht`);
    }
  }
  return found;
}

test('index.html: jeder Beleg-Link fuehrt auf das, was die Aussage belegt', () => {
  const html = read('index.html');
  assert.deepEqual(proofLinkFindings(html), []);
  for (const [lang, text] of bothLangs(html, 'tb_out_code')) {
    assert.match(text, lang === 'en' ? /update check/i : /Versionsprüfung/, `tb_out_code (${lang}) sagt nicht, was hinter dem Link steht`);
  }
});

/** Trennpunkte der Proof-Leiste stehen nicht als Text im Markup und nicht im Sternskript. */
function proofSeparatorFindings(html, starScript) {
  const found = [];
  // Seit S1 (2026-10-30) steht die Leiste im Hero und traegt kein inneres
  // .wrap mehr: sie endet am ersten </div>.
  const bar = (stripComments(html).match(/<div class="proof">([\s\S]*?)<\/div>/) || [])[1];
  if (!bar) return ['Proof-Leiste nicht gefunden'];
  if (/·/.test(stripTags(bar))) found.push('Trennpunkt als Text in der Proof-Leiste (bleibt beim Umbruch am Zeilenende stehen)');
  const rule = (starScript.match(/gh-stars-proof[\s\S]*?replacement:\s*`([^`]*)`/) || [])[1];
  if (rule === undefined) found.push('Proof-Muster in update-gh-stars.mjs nicht gefunden');
  else if (/·/.test(rule)) found.push('update-gh-stars.mjs schreibt den Trennpunkt zurueck in die Proof-Leiste');
  return found;
}

/** Die englische Zusammenfassung im Impressum verlinkt die englische Datenschutzerklaerung. */
function enSummaryLinks(html) {
  const summary = (html.match(/<p lang="en" class="en-summary">([\s\S]*?)<\/p>/) || [])[1];
  return summary === undefined ? null : [...summary.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
}

test('impressum.html: die englische Zusammenfassung verlinkt die englische Datenschutzerklaerung', () => {
  const links = enSummaryLinks(read('impressum.html'));
  assert.ok(links && links.length, 'en-summary nicht gefunden - Muster veraltet?');
  assert.deepEqual(links.filter((h) => h === 'datenschutz.html'), [], 'englischer Text verlinkt den deutschen Rechtstext');
  assert.ok(links.includes('privacy.html'), 'en-summary verlinkt privacy.html nicht');
});

test('index.html: die Proof-Leiste traegt ihre Trennpunkte im CSS, nicht im Text', () => {
  assert.deepEqual(proofSeparatorFindings(read('index.html'), repo('scripts/update-gh-stars.mjs')), []);
});

test('die Such-, Symbol- und Beleg-Guards erkennen den Schaden, gegen den sie gebaut sind', () => {
  const html = read('index.html');
  const built = builtArchitectures();
  // JSON-LD: kaputtes JSON, falsche url, ungebaute Architektur.
  const brokenJson = html.replace('"@type": "SoftwareApplication",', '"@type": "SoftwareApplication"');
  assert.notEqual(brokenJson, html);
  assert.match(jsonLdFindings(brokenJson, { built }).join(), /nicht parsebar/);
  const wrongUrl = html.replace('"url": "https://yuvomi.cloud/"', '"url": "https://yuvomi.cloud/de/"');
  assert.notEqual(wrongUrl, html);
  assert.match(jsonLdFindings(wrongUrl, { built }).join(), /nicht das canonical/);
  assert.match(jsonLdFindings(html, { built: new Set(['amd64']) }).join(), /ungebaute Architektur: arm64/);
  assert.match(unbuiltArchitectures('about 500 MB, for amd64, arm64 and armv7', built).join(), /armv7/);
  // Symbole: Link entfernt, Datei falsch benannt.
  assert.deepEqual(iconFindings(html.replace(/\s*<link rel="apple-touch-icon"[^>]*>/, '')), ['apple-touch-icon fehlt']);
  assert.deepEqual(iconFindings(html.replace('href="favicon-32.png"', 'href="favicon.png"')), ['favicon.png: Datei fehlt in docs/']);
  // Sitemap: eine Seite fehlt, robots ohne Zeile.
  const pages = PAGES.map((p) => [p, read(p)]);
  const lessMap = read('sitemap.xml').replace(/\s*<url><loc>https:\/\/yuvomi\.cloud\/impressum\.html<\/loc><\/url>/, '');
  assert.deepEqual(sitemapFindings(lessMap, read('robots.txt'), pages), ['impressum.html (https://yuvomi.cloud/impressum.html) fehlt in der Sitemap']);
  assert.deepEqual(sitemapFindings(read('sitemap.xml'), 'User-agent: *\nAllow: /\n', pages), ['robots.txt ohne Sitemap-Zeile']);
  // meta description: das Skript setzt sie nicht mehr.
  const noSwitch = html.replace(/document\.querySelector\('meta\[name="description"\]'\)\.setAttribute\('content', s\.meta_desc\);/, '');
  assert.notEqual(noSwitch, html);
  assert.deepEqual(metaDescFindings(noSwitch), ['kein Skript setzt die meta description']);
  // Beleg-Links: der Anlassfall (Datenschutzerklaerung der Website) und eine Einzeldatei ohne Pruefung.
  const oldProof = html.replace(/(<a class="pi proof-link"[^>]*?)data-href-en="[^"]+"/, '$1data-href-en="privacy.html"');
  assert.notEqual(oldProof, html);
  assert.match(proofLinkFindings(oldProof).join(), /en: privacy\.html zeigt nicht in eine README/);
  const otherFile = html.replace(/server\/routes\/changelog\.js" data-t="tb_out_code"/, 'server/routes/weather.js" data-t="tb_out_code"');
  assert.notEqual(otherFile, html);
  assert.match(proofLinkFindings(otherFile).join(), /enthaelt die Versionspruefung nicht/);
  // Trennpunkte: als Text zurueck, und das Sternskript schreibt ihn wieder.
  // Ohne die Sprachzahl im Muster: sie waechst mit jeder neuen Sprache (24 -> 25 mit pt-BR).
  const textSep = html.replace(/<span class="pi"><b>\d+<\/b> <span data-t="proof_langs">/, '<span class="sep">·</span>\n    $&');
  assert.notEqual(textSep, html);
  assert.equal(proofSeparatorFindings(textSep, repo('scripts/update-gh-stars.mjs')).length, 1);
  const oldScript = repo('scripts/update-gh-stars.mjs').replace(/(gh-stars-proof[\s\S]*?replacement:\s*`)\$1\$\{stars\}\$2`/, '$1$1${stars} ·$2`');
  assert.notEqual(oldScript, repo('scripts/update-gh-stars.mjs'));
  assert.deepEqual(proofSeparatorFindings(html, oldScript), ['update-gh-stars.mjs schreibt den Trennpunkt zurueck in die Proof-Leiste']);
  // Impressum: der Anlassfall.
  const imp = read('impressum.html');
  const oldImp = imp.replace(/(<p lang="en" class="en-summary">[\s\S]*?)href="privacy\.html"/, '$1href="datenschutz.html"');
  assert.notEqual(oldImp, imp);
  assert.ok(enSummaryLinks(oldImp).includes('datenschutz.html') && !enSummaryLinks(oldImp).includes('privacy.html'));
});

// ── (15) Die Installationsseite haelt jeden Weg bis zum Ende ─────────────────

/**
 * Re-Critique vom 2026-09-29 (abends). Fuenf Stellen, an denen ein Weg vor dem
 * Ziel abriss oder etwas behauptete, das die Quelle nicht sagt:
 *   - Proxmox installierte `docker-compose-v2` - das Paket gibt es in Debian
 *     trixie nicht (packages.debian.org: "No such package"; `docker-compose`
 *     2.26 liefert /usr/libexec/docker/cli-plugins/docker-compose). `pct create`
 *     griff auf eine Vorlage `debian-13-standard_13.0-1`, die weder
 *     heruntergeladen wurde noch heute noch auf dem Spiegel liegt (13.1-2, 13.6-1).
 *   - Proxmox Schritt 3 verlinkte den Docker-Tab. Der Klick schaltete den Scope
 *     auf Docker, und die Erfolgsbox nannte localhost:3000 statt der
 *     Container-IP.
 *   - Der Web-Installer lauscht nur auf 127.0.0.1 (install-server.js); "oeffnet
 *     http://localhost:8090" scheiterte fuer jeden, der vor einem anderen Geraet
 *     sitzt als dem Server.
 *   - Wer Podman waehlte, bekam ab der Fehlerbehebung wieder nur
 *     `docker compose`.
 *   - Umbrel stand unter "euer App-Store hat beide abgefragt", fragt aber
 *     nichts: es setzt beide Schluessel aus APP_SEED. TrueNAS hiess den
 *     Schluessel "empfohlen", sein eigenes Formular "(Optional)".
 * Dazu die Schluesselentscheidung, die erst NACH dem Start erklaert wurde.
 * ------------------------------------------------------------------------- */

const PODMAN_COMPOSE = 'podman compose -f podman-compose.yml';

/** Der Markup-Teil vor dem Woerterbuch, ohne Kommentare. */
const pageBody = (html) => stripComments(html.split('<script>\n  (function(){')[0]);

/** Das Panel eines Tabs bis zum naechsten Panel oder Sektionsende. */
function panelOf(html, slug) {
  const body = pageBody(html);
  const start = body.indexOf(`id="panel-${slug}"`);
  if (start < 0) return '';
  const rest = body.slice(start);
  const end = rest.search(/<div class="tab-panel\b|<\/section>/);
  return end < 0 ? rest : rest.slice(0, end);
}

/** Der Inhalt einer Sektion. */
function sectionOf(html, id) {
  return pageBody(html).match(new RegExp(`<section[^>]*\\sid="${id}"[^>]*>([\\s\\S]*?)</section>`))?.[1] || '';
}

/**
 * Codeplatten als Text, Zeile fuer Zeile (stripTags faltet Umbrueche zu
 * Leerzeichen, deshalb vorher trennen); `.ln`-Zeilen der Download-Platten
 * werden wieder Zeilen.
 */
function plateTexts(fragment) {
  return [...fragment.matchAll(/<div class="code-block[^"]*">([\s\S]*?)<\/div>/g)]
    .map((m) => m[1].replace(/<span class="ln">/g, '\n').split('\n')
      .map((l) => decode(stripTags(l)).replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n'));
}

/** Ein Fragment ohne seine Podman-Varianten (mit und ohne Kopierknopf). */
const withoutPodman = (frag) => frag.replace(/<div class="eng-podman">[\s\S]*?(?:<\/button><\/div><\/div>|<\/div><\/div><\/div>)/g, '');

function proxmoxFindings(html) {
  const found = [];
  const px = panelOf(html, 'proxmox');
  if (!px) return ['Proxmox-Panel nicht gefunden'];
  const plates = plateTexts(px);
  const all = plates.join('\n');
  if (!/^pveam update$/m.test(all)) found.push('kein `pveam update` - die Vorlagenliste ist auf einem frischen Host leer');
  if (!/^pveam download local /m.test(all)) found.push('kein `pveam download` - pct create greift auf eine Vorlage, die lokal nicht liegt');
  if (/debian-\d+-standard_\d/.test(all)) found.push('Vorlage mit fester Versionsnummer - veraltet mit dem naechsten Debian-Punkt-Release');
  if (/docker-compose-v2/.test(stripComments(html))) found.push('`docker-compose-v2` gibt es in Debian trixie nicht (das Paket heisst docker-compose)');
  if (!/apt install[^\n]*\sdocker-compose(?:\s|$)/m.test(all)) found.push('apt installiert kein Compose');
  if (/href=\\?"#(?:docker|podman)\\?"/.test(px)) found.push('Link in den Docker-Tab: er schaltet den Scope um, die Erfolgsbox nennt dann localhost');
  for (const plate of plateTexts(withoutPodman(panelOf(html, 'docker')))) {
    if (!plates.some((p) => p.includes(plate))) found.push(`Docker-Schritt fehlt im Proxmox-Panel: ${plate.split('\n')[0]}`);
  }
  return found;
}

function enginePairFindings(html) {
  const found = [];
  const blocks = { en: dictBlock(html, 'en'), de: dictBlock(html, 'de') };
  for (const id of ['troubleshooting', 'optional', 'open']) {
    const sec = sectionOf(html, id);
    if (!sec) { found.push(`#${id} nicht gefunden`); continue; }
    const pairs = [...sec.matchAll(/<div class="eng-docker">([\s\S]*?)<div class="eng-podman">([\s\S]*?(?:<\/button><\/div><\/div>|<\/div><\/div><\/div>))/g)];
    const dockerPlates = plateTexts(sec).filter((p) => /\bdocker compose\b/.test(p));
    if (dockerPlates.length !== pairs.length) {
      found.push(`#${id}: ${dockerPlates.length} Platten mit docker compose, aber ${pairs.length} Docker/Podman-Paare`);
    }
    for (const [, d, p] of pairs) {
      const norm = (t) => t.split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).join('\n');
      const want = norm(plateTexts(d).join('\n'));
      const got = norm(plateTexts(p).join('\n').split(PODMAN_COMPOSE).join('docker compose'));
      if (!plateTexts(p).join('\n').includes(PODMAN_COMPOSE)) found.push(`#${id}: Podman-Platte ohne ${PODMAN_COMPOSE}: ${plateTexts(p)[0]}`);
      else if (want !== got) found.push(`#${id}: Podman-Platte sagt etwas anderes als die Docker-Platte:\n    ${want}\n    ${got}`);
    }
    // Die Prosa bleibt engine-neutral: ein `docker compose` im Satz steht auch
    // dann da, wenn oben Podman gewaehlt ist.
    for (const key of new Set([...sec.matchAll(/data-t="([\w-]+)"/g)].map((m) => m[1]))) {
      for (const lang of ['en', 'de']) {
        const raw = dictValue(blocks[lang], key);
        if (raw !== null && /docker compose/.test(stripTags(unescapeJs(raw)))) found.push(`#${id}: ${key} (${lang}) nennt docker compose im Fliesstext`);
      }
    }
  }
  return found;
}

function scopeFindings(html) {
  const found = [];
  const map = html.match(/var SCOPE_OF = (\{[^}]*\})/)?.[1];
  if (!map) return ['SCOPE_OF nicht gefunden - Muster veraltet?'];
  const scopeOf = Object.fromEntries([...map.matchAll(/(\w+):\s*'(\w+)'/g)].map((m) => [m[1], m[2]]));
  const body = pageBody(html);
  const served = new Set([...body.matchAll(/data-scope="([^"]+)"/g)].flatMap((m) => m[1].split(/\s+/)));
  const known = new Set([...Object.values(scopeOf), 'terminal']);
  for (const s of served) if (!known.has(s)) found.push(`data-scope "${s}" gehoert zu keinem Tab`);
  for (const s of known) if (!served.has(s)) found.push(`Scope "${s}" hat keinen einzigen Knoten - der Weg endet ohne Text`);
  const umbrel = repo('deploy/umbrel/docker-compose.yml');
  if (/SESSION_SECRET=\$\{APP_SEED\}/.test(umbrel) && /DB_ENCRYPTION_KEY=\$\{APP_SEED\}/.test(umbrel)) {
    if (scopeOf.umbrel === scopeOf.truenas || scopeOf.umbrel === scopeOf.unraid) {
      found.push('Umbrel teilt den Scope mit TrueNAS/Unraid, fragt aber nichts ab: es setzt beide Schluessel aus APP_SEED');
    }
    const storeNode = body.match(/data-scope="([^"]+)"[^>]*data-t="env_where_store"/)?.[1] || '';
    if (storeNode.split(/\s+/).includes(scopeOf.umbrel)) found.push('env_where_store ("im Installationsformular") erreicht auch Umbrel');
    if (!new RegExp(`data-scope="(?:[^"]*\\s)?${scopeOf.umbrel}(?:\\s[^"]*)?"[^>]*data-t="env_where_umbrel"`).test(body)) found.push('kein eigener .env-Satz fuer Umbrel');
  } else {
    found.push('deploy/umbrel/docker-compose.yml setzt die Schluessel nicht mehr aus APP_SEED - Umbrel-Texte neu pruefen');
  }
  const q = repo('deploy/truenas/questions.yaml');
  if (!/label: Database Encryption Key \(Optional\)/.test(q)) found.push('questions.yaml: Label des Schluessels geaendert - Wortlaut neu pruefen');
  for (const [lang, text] of bothLangs(html, 'step_tn2_desc')) {
    if (/recommended|empfohlen/i.test(text) || !/optional/i.test(text)) found.push(`step_tn2_desc (${lang}): das Formular sagt "(Optional)", die Seite nicht`);
  }
  return found;
}

function installerFindings(html) {
  const found = [];
  const src = repo('tools/installer/install-server.js');
  const port = src.match(/const PORT = (\d+);/)?.[1];
  const host = src.match(/\.listen\(PORT, '([^']+)'/)?.[1];
  if (!port || !host) return ['install-server.js: PORT oder listen-Host nicht gefunden - Muster veraltet?'];
  if (/^(?:127\.0\.0\.1|localhost|::1)$/.test(host)) {
    for (const [lang, text] of bothLangs(html, 'step_inst3_remote')) {
      if (!text.includes(`ssh -L ${port}:localhost:${port}`)) found.push(`step_inst3_remote (${lang}) nennt keinen Tunnel auf ${port}`);
    }
    if (!panelOf(html, 'installer').includes('data-t="step_inst3_remote"')) found.push('der Tunnel-Hinweis steht nicht im Web-Installer-Panel');
  }
  if (!existsSync(resolve(ROOT, 'install.sh'))) found.push('install.sh gibt es nicht mehr');
  for (const [lang, text] of bothLangs(html, 'step_inst2_cli')) {
    if (!text.includes('bash install.sh')) found.push(`step_inst2_cli (${lang}) nennt install.sh nicht`);
  }
  return found;
}

function decisionFindings(html) {
  const found = [];
  for (const [slug, start] of [['docker', 'step_a3_title'], ['proxmox', 'step_a3_title'], ['source', 'step_b3_title']]) {
    const panel = panelOf(html, slug);
    const w = panel.indexOf('data-t="step_a2_warning"');
    const s = panel.indexOf(`data-t="${start}"`);
    if (s < 0) found.push(`${slug}: Startschritt nicht gefunden - Muster veraltet?`);
    else if (w < 0) found.push(`${slug}: keine Schluesselentscheidung vor dem Start`);
    else if (w > s) found.push(`${slug}: die Schluesselentscheidung steht erst nach dem Start`);
  }
  for (const [lang, text] of bothLangs(html, 'step_a2_warning')) {
    if (!text.includes('DB_ENCRYPTION_KEY')) found.push(`step_a2_warning (${lang}) nennt den Schluessel nicht`);
  }
  return found;
}

/** Karten, die keine Bedienelemente sind, heben sich nicht unter dem Zeiger. */
function cardLiftFindings(html) {
  return inlineStyles(html).flatMap((css) => [...eachRule(css)])
    .filter((r) => /\.opt-card:hover/.test(r.selector) && /transform\s*:\s*translate/.test(r.body))
    .map((r) => `${r.selector} hebt die ganze Karte an, klickbar ist nur der Link`);
}

test('install.html: Proxmox laedt seine Vorlage, installiert ein Debian-13-Paket und fuehrt die Docker-Schritte selbst', () => {
  assert.deepEqual(proxmoxFindings(read(INSTALL)), []);
});

test('install.html: jeder Compose-Befehl nach den Schritten ist ein Docker/Podman-Paar', () => {
  assert.deepEqual(enginePairFindings(read(INSTALL)), []);
});

test('install.html: Umbrel hat einen eigenen Scope, TrueNAS spricht wie sein Formular', () => {
  assert.deepEqual(scopeFindings(read(INSTALL)), []);
});

test('install.html: der Web-Installer nennt den Tunnel, solange er nur lokal lauscht', () => {
  assert.deepEqual(installerFindings(read(INSTALL)), []);
});

test('install.html: die Schluesselentscheidung steht vor dem Start, die Optionskarten heben sich nicht', () => {
  const html = read(INSTALL);
  assert.deepEqual(decisionFindings(html), []);
  assert.deepEqual(cardLiftFindings(html), []);
});

test('die Guards aus (15) erkennen den Schaden, gegen den sie gebaut sind', () => {
  const html = read(INSTALL);
  const hit = (list, re) => list.some((f) => re.test(f));
  // Proxmox: der Stand vor dem Fix - v2-Paket, feste Vorlage ohne Download, Link in den Docker-Tab.
  const pxOld = html
    .replace('pveam update&#10;', '').replace('pveam update\n', '')
    .replace(/docker-compose curl openssl/g, 'docker-compose-v2 curl openssl')
    .replace('"local:vztmpl/$TEMPLATE"', 'local:vztmpl/debian-13-standard_13.0-1_amd64.tar.zst')
    // Im Panel, nicht im Woerterbuch: das steht seit S8 VOR den Panels (fruehe
    // Uebersetzung), und ein schlichtes replace traefe dort den ersten Treffer.
    .replace(/(id="panel-proxmox"[\s\S]*?)<a href="#open">/, '$1<a href="#docker">');
  const px = proxmoxFindings(pxOld);
  for (const re of [/pveam update/, /docker-compose-v2/, /feste[rn]? Versionsnummer/, /Docker-Tab/]) assert.ok(hit(px, re), `Proxmox-Guard blind fuer ${re}: ${px.join(' | ')}`);
  // Ein Docker-Schritt, der im Proxmox-Panel fehlt, faellt auf.
  const pxShort = html.replace(/(id="panel-proxmox"[\s\S]*?)docker compose logs -f/, '$1docker compose logs');
  assert.ok(hit(proxmoxFindings(pxShort), /Docker-Schritt fehlt/), 'Kopplung Docker- zu Proxmox-Panel blind');
  // Podman: eine Platte ohne Paar und ein Satz mit docker compose.
  const engOld = html
    .replace(/(<section[^>]*id="troubleshooting"[\s\S]*?)<div class="eng-podman">[\s\S]*?<\/div><\/div><\/div>/, '$1')
    .replace("then start it again:',", "then run <code>docker compose up -d</code> again.',");
  const eng = enginePairFindings(engOld);
  assert.ok(hit(eng, /Docker\/Podman-Paare/) && hit(eng, /nennt docker compose im Fliesstext/), `Paar-Guard blind: ${eng.join(' | ')}`);
  const engWrong = html.replace(`${PODMAN_COMPOSE} ps`, `${PODMAN_COMPOSE} top`);
  assert.ok(hit(enginePairFindings(engWrong), /sagt etwas anderes/), 'Paar-Guard vergleicht die Befehle nicht');
  // Scope: Umbrel zurueck unter "store", TrueNAS wieder "recommended".
  const scOld = html.replace("umbrel: 'umbrel'", "umbrel: 'store'")
    // Der Satz sagt seit #2507 "optional on a new installation" statt
    // "(optional, but irreversible...)"; die Verletzung muss dem Wortlaut
    // folgen, der Guard selbst bleibt unveraendert.
    .replaceAll('Both fields are optional on a new installation', 'Both fields are recommended on a new installation');
  const sc = scopeFindings(scOld);
  for (const re of [/APP_SEED/, /keinen einzigen Knoten|gehoert zu keinem Tab/, /step_tn2_desc \(en\)/]) assert.ok(hit(sc, re), `Scope-Guard blind fuer ${re}: ${sc.join(' | ')}`);
  // Installer ohne Tunnel.
  assert.ok(hit(installerFindings(html.replace(/ssh -L 8090:localhost:8090/g, 'ssh user@server')), /Tunnel/), 'Tunnel-Guard blind');
  // Entscheidung erst nach dem Start (im Proxmox-Panel), und die Kartenhebung.
  const decOld = html.replace(/(id="panel-proxmox"[\s\S]*?)data-t="step_a2_warning"/, '$1data-t="step_a2_note"');
  assert.ok(hit(decisionFindings(decOld), /proxmox: keine Schluesselentscheidung/), 'Entscheidungs-Guard blind');
  const liftOld = html.replace('</style>', '.opt-card:hover { transform: translateY(-3px); box-shadow: var(--shadow-md); }\n</style>');
  assert.equal(cardLiftFindings(liftOld).length, 1, 'Kartenhebungs-Guard blind');
});

// ── (16) Die Zusagen der Landing-Page aus Runde 2 ────────────────────────────

/**
 * Runde 2 der Critique (2026-09-29) fand drei Saetze, die mehr versprachen als
 * der Code: "It is already on the shopping list" (der Vorrat setzt nichts von
 * selbst auf die Liste - es ist ein Tipp auf den Warenkorb der Zeile), "speaks
 * up before one of them is reached" (erinnert wird nur an Ablaufdaten, nie an
 * einen Mindestbestand), und "credits whoever it was assigned to" (seit 2.68.0
 * bekommt eine benannte erledigende Person die Punkte, nicht die Zuweisung).
 * Die README trug zwei davon woertlich mit. Dazu kam eine neue Zusage, die
 * Sicherheitsfrage der Longevity-Sektion.
 *
 * Jede Zeile hier: was die Seite (oder README) sagt, und woran es haengt. Ein
 * `never` ist ein Satz, der nicht zurueckkommen darf.
 */
const R2_CLAIMS = [
  // Wochenplan -> Einkaufsliste (Critique 2026-09-30): ein Import-Dialog mit
  // vorbelegtem Zeitraum, den jemand bestaetigt - kein Tipp. Die Route
  // week-to-shopping-list hat keinen UI-Aufrufer.
  { where: 'ho_1_d', says: { en: /^One import sends every ingredient from the week's plan to the shared list, sorted by aisle, with the next seven days pre-selected\./, de: /^Ein Import schickt alle Zutaten der Wochenplanung nach Gang sortiert auf die geteilte Liste; die nächsten sieben Tage sind schon ausgewählt\./ },
    holds: (s) => /\/import-meal-plan`/.test(s.shoppingPage) && /addLocalDays\(today, 6\)/.test(s.shoppingPage),
    what: 'Import-Dialog mit vorausgewaehlten sieben Tagen (public/pages/shopping/dialogs/meal-import.ts openMealPlanImport)' },
  // Vorrat
  { where: 'ho_4_b', says: { en: /^One tap puts it on the shopping list$/, de: /^Ein Tipp setzt es auf die Einkaufsliste$/ },
    holds: (s) => /data-action="\$\{productId == null \? 'to-shopping'/.test(s.pantryCart) && /\/import-pantry/.test(s.pantryTransfer),
    what: 'Warenkorb-Knopf der Vorratszeile (public/pages/pantry/views/row.ts, to-shopping -> import-pantry)' },
  { where: 'ho_4_d', says: { en: /reminds you before something expires/, de: /erinnert euch, bevor etwas abläuft/ },
    holds: (s) => /expires_on/.test(s.pantryReminders) && !/min_quantity/.test(s.pantryReminders),
    what: 'Erinnerungen nur an Ablaufdaten (server/services/pantry-reminders.js liest expires_on, nie min_quantity)' },
  // Punkte
  { where: 'ho_2_d', says: { en: /go to whoever did it/, de: /Die bekommt, wer sie erledigt hat/ },
    holds: (s) => /if \(doneByUserId\) return enrolled\.has\(doneByUserId\)/.test(s.rewards),
    what: 'die benannte Person schlaegt die Zuweisung (server/services/rewards.js rewardTargets)' },
  { where: 'm_rewards_d', says: { en: /go to whoever did it/, de: /bekommt, wer sie erledigt hat/ },
    holds: (s) => /if \(doneByUserId\) return enrolled\.has\(doneByUserId\)/.test(s.rewards),
    what: 'die benannte Person schlaegt die Zuweisung (server/services/rewards.js rewardTargets)' },
  // Sicherheit (long_k4 + long_a4). Seit S1 (Website-Critique 2026-10-30) ist
  // die Frage ein Akkordeon: der Kernsatz (vorher das <b> am Anfang von
  // long_a4) steht offen als long_k4, der Rest der Antwort hinter der Klappe.
  // Die Zusage zur haushaltsweiten Pflicht steht im Kernsatz.
  { where: 'long_k4', says: { en: /an admin can require it for the whole household/, de: /ein Admin kann ihn für den ganzen Haushalt verlangen/ },
    holds: (s) => /export function setRequiredForHousehold/.test(s.twoFactor) && /export function isRequiredForHousehold/.test(s.twoFactor),
    what: 'haushaltsweite Pflicht (server/services/two-factor.js set/isRequiredForHousehold)' },
  { where: 'long_a4', says: { en: /\(TOTP\), with recovery codes/, de: /\(TOTP\), mit Wiederherstellungscodes/ },
    holds: (s) => s.totp && /user_recovery_codes/.test(s.twoFactor),
    what: 'TOTP und Wiederherstellungscodes (server/utils/totp.js, user_recovery_codes)' },
  { where: 'long_a4', says: { en: /invite link and pick their own password/, de: /Einladungslink und wählen ihr Passwort selbst/ },
    holds: (s) => s.auth.routes.has('POST /invites/accept'),
    what: 'Einladung annehmen mit eigenem Passwort (server/auth.js POST /invites/accept)' },
  { where: 'long_a4', says: { en: /password login can be switched off for the household/, de: /Passwort-Anmeldung für den Haushalt abschalten/ },
    holds: (s) => s.auth.exports.has('isPasswordLoginEnabled') && /AUTH_ALLOW_PASSWORD_LOGIN=false/.test(s.envExample),
    what: 'SSO als einziger Weg (server/auth.js isPasswordLoginEnabled, .env.example AUTH_ALLOW_PASSWORD_LOGIN)' },
  { where: 'long_a4', says: { en: /signed out from any of your other devices/, de: /von jedem eurer anderen Geräte aus ab/ },
    holds: (s) => s.auth.routes.has('POST /logout-others'),
    what: 'andere Sitzungen beenden (server/auth.js POST /logout-others)' },
];

/** Saetze, die nicht zurueckkommen duerfen - auf der Seite (beide Sprachen) und in den READMEs. */
const R2_NEVER = [
  /already on the (shopping )?list/i, /steht schon auf der (Einkaufs)?[Ll]iste/,
  /speaks up before one of them/i, /bevor eines davon erreicht ist/,
  /credits? (whoever it was assigned to|the assigned member)/i, /assigned member's account/i,
  /dem zuständigen Mitglied gutgeschrieben/, /landen auf dem Konto der zugewiesenen Person/,
  /One tap sends every ingredient/i, /Ein Tipp schickt alle Zutaten/,
  /one-tap import from the meal plan/i, /Ein-Tipp-Import aus dem Essensplan/,
];

function r2Sources() {
  const src = (p) => readFileSync(resolve(ROOT, p), 'utf8');
  return {
    // Kopplung an Knopf und Uebernahme; ihr Verhalten misst test:pantry-page.
    pantryCart: src('public/pages/pantry/views/row.ts'),
    pantryTransfer: src('public/pages/pantry/to-shopping.ts'),
    // Die Zusage haengt am Import-Dialog selbst (Kopplung); sein Verhalten misst test:shopping-page.
    shoppingPage: src('public/pages/shopping/dialogs/meal-import.ts'),
    pantryReminders: src('server/services/pantry-reminders.js'),
    rewards: src('server/services/rewards.js'),
    twoFactor: src('server/services/two-factor.js'),
    totp: existsSync(resolve(ROOT, 'server/utils/totp.js')),
    // Routen und Exporte der Auth-Fassade am laufenden Programm (test/helpers/auth-probe.js).
    auth: probeAuth(),
    envExample: src('.env.example'),
    readmes: { 'README.md': src('README.md'), 'README.de.md': src('README.de.md') },
  };
}

/** Alles, was an (16) nicht stimmt, als lesbare Zeilen. */
function r2Findings(html, sources) {
  const found = [];
  for (const lang of ['en', 'de']) {
    const block = dictBlock(html, lang);
    for (const c of R2_CLAIMS) {
      const raw = dictValue(block, c.where);
      const text = raw === null ? '' : stripTags(unescapeJs(raw));
      if (!c.says[lang].test(text)) found.push(`${c.where} (${lang}) sagt nicht mehr ${c.says[lang]} - R2_CLAIMS nachziehen`);
      else if (!c.holds(sources)) found.push(`${c.where} (${lang}): haengt an ${c.what}, und das haelt nicht mehr`);
    }
    for (const [key, text] of dictEntries(block)) {
      for (const re of R2_NEVER) if (re.test(text)) found.push(`${key} (${lang}) sagt wieder ${re}`);
    }
  }
  for (const [file, md] of Object.entries(sources.readmes)) {
    for (const re of R2_NEVER) if (re.test(md)) found.push(`${file} sagt wieder ${re}`);
  }
  // Die Sicherheitsfrage steht auch im Markup (ohne JS), nicht nur im Woerterbuch -
  // Frage, Kernsatz und Rest der Antwort (Akkordeon seit S1).
  if (!/<dt data-t="long_q4">/.test(html) || !/data-t="long_k4"/.test(html) || !/data-t="long_a4"/.test(html)) found.push('long_q4/long_a4 fehlen im Markup');
  return found;
}

test('index.html + READMEs: Vorrat, Punkte und Sicherheit sagen nur, was der Code haelt', () => {
  assert.deepEqual(r2Findings(read('index.html'), r2Sources()), []);
});

test('der Guard aus (16) erkennt den Schaden, gegen den er gebaut ist', () => {
  const html = read('index.html');
  const real = r2Sources();
  const hit = (list, re) => list.some((l) => re.test(l));
  // Die alten Saetze, auf der Seite und in der README.
  const oldPage = html.replace("ho_4_b:'One tap puts it on the shopping list'", "ho_4_b:'It is already on the shopping list'")
    .replace("m_rewards_d:'Points on tasks go to whoever did it,", "m_rewards_d:'Points on tasks credit the assigned member,");
  assert.notEqual(oldPage, html, 'Vorbedingung: ho_4_b und m_rewards_d stehen so im Woerterbuch');
  const f1 = r2Findings(oldPage, real);
  assert.ok(hit(f1, /ho_4_b \(en\) sagt nicht mehr/) && hit(f1, /ho_4_b \(en\) sagt wieder/), f1.join(' | '));
  assert.ok(hit(f1, /m_rewards_d \(en\) sagt wieder/), f1.join(' | '));
  const oldReadme = { ...real, readmes: { ...real.readmes, 'README.md': real.readmes['README.md'].replace('goes on the list with one tap', 'is already on the list') } };
  assert.ok(hit(r2Findings(html, oldReadme), /README\.md sagt wieder/), 'README-Satz faellt nicht auf');
  // Die Uebergabe Wochenplan -> Einkauf wird wieder zum Tipp.
  const oneTap = html.replace("ho_1_d:'One import sends every ingredient", "ho_1_d:'One tap sends every ingredient")
    .replace('with swipe gestures and an import from the meal plan', 'with swipe gestures and one-tap import from the meal plan');
  assert.notEqual(oneTap, html, 'Vorbedingung: ho_1_d steht so im Woerterbuch');
  const f2 = r2Findings(oneTap, real);
  assert.ok(hit(f2, /ho_1_d \(en\) sagt nicht mehr/) && hit(f2, /ho_1_d \(en\) sagt wieder/) && hit(f2, /m_shop_d \(en\) sagt wieder/), f2.join(' | '));
  const noImport = { ...real, shoppingPage: real.shoppingPage.replace('addLocalDays(today, 6)', 'addLocalDays(today, 0)') };
  assert.ok(hit(r2Findings(html, noImport), /ho_1_d \(de\): haengt an Import-Dialog/), 'Import-Guard blind');
  // Der Code verliert, woran die Zusage haengt.
  const lowStock = { ...real, pantryReminders: real.pantryReminders + '\nconst low = item.min_quantity;' };
  assert.ok(hit(r2Findings(html, lowStock), /ho_4_d \(de\): haengt an Erinnerungen nur an Ablaufdaten/), 'Vorrats-Erinnerung blind');
  const assignee = { ...real, rewards: real.rewards.replace('if (doneByUserId) return enrolled.has(doneByUserId)', 'if (false) return null') };
  assert.ok(hit(r2Findings(html, assignee), /ho_2_d \(en\): haengt an/), 'Punkte-Guard blind');
  const noLogout = { ...real, auth: { ...real.auth, routes: new Set([...real.auth.routes].filter((r) => r !== 'POST /logout-others')) } };
  assert.ok(hit(r2Findings(html, noLogout), /long_a4 \(de\): haengt an andere Sitzungen beenden/), 'Abmelde-Guard blind');
  const no2fa = { ...real, twoFactor: real.twoFactor.replace('export function setRequiredForHousehold', 'function setRequiredForHousehold') };
  assert.ok(hit(r2Findings(html, no2fa), /long_k4 \(en\): haengt an haushaltsweite Pflicht/), '2FA-Guard blind');
  // Die Frage verschwindet aus dem Markup.
  assert.ok(hit(r2Findings(html.replace('<dt data-t="long_q4">', '<dt>'), real), /long_q4\/long_a4 fehlen im Markup/));
});


// ── (16b) Die Fragen aus den Kommentaren (5-8) ──────────────────────────────

/**
 * Unter Caschys Artikel (24.10.2026) und dem Deployn-Video kamen vier Fragen
 * immer wieder: gibt es eine Store-App, geht es offline, braucht es den
 * CalDAV-/Nextcloud-Server noch, geht Home Assistant. Die Longevity-Sektion
 * beantwortet sie als long_q5..long_q8. Jede Zusage haengt hier an der Stelle
 * im Code, die sie haelt - wie (16) fuer long_a4.
 */
const FAQ_CLAIMS = [
  { where: 'long_a5', says: { en: /starts full screen like any other app/, de: /startet sie im Vollbild wie jede andere App/ },
    holds: (s) => /"display": "standalone"/.test(s.manifest),
    what: 'Vollbild nach der Installation (public/manifest.json display standalone)' },
  { where: 'long_a5', says: { en: /push notifications even while it is closed; for that your server needs HTTPS/, de: /Push-Benachrichtigung, auch wenn sie geschlossen ist; dafür braucht euer Server HTTPS/ },
    holds: (s) => /self\.addEventListener\('push'/.test(s.sw),
    what: "Push im Service Worker (public/sw.js addEventListener('push'))" },
  { where: 'long_a6', says: { en: /Calendar, tasks, the shopping list, contacts and the overview keep the state your phone last loaded/, de: /Kalender, Aufgaben, Einkaufsliste, Kontakte und die Übersicht behalten den Stand, den euer Handy zuletzt geladen hat/ },
    holds: (s) => {
      const list = s.sw.match(/API_CACHE_WHITELIST = \[([^\]]*)\]/);
      return !!list && ['/calendar', '/tasks', '/shopping', '/contacts', '/dashboard'].every((p) => list[1].includes(`'${p}'`));
    },
    what: 'Read-only-Cache der fuenf Module (public/sw.js API_CACHE_WHITELIST)' },
  { where: 'long_a6', says: { en: /ticking something off while offline is refused with a note/, de: /Abhaken ohne Netz lehnt Yuvomi mit einem Hinweis ab/ },
    holds: (s) => /err[\s)]*\?\.status === 0\) return 'common\.errorOfflineMutation'/.test(s.friendlyErrorModule),
    what: 'Offline-Hinweis bei Aenderungen (public/utils/friendly-error.ts common.errorOfflineMutation)' },
  { where: 'long_a7', says: { en: /It is not a CalDAV server itself/, de: /Ein CalDAV-Server ist es selbst aber nicht/ },
    // `client.propfind(...)` in cardav-sync.js ist der ausgehende Abgleich und
    // zaehlt nicht; gesucht ist ein Endpunkt, der selbst DAV beantwortet.
    holds: (s) => !s.serverSources.some((src) => /well-known\/(caldav|carddav)|\b(app|router)\.propfind\(|req\.method === 'PROPFIND'/.test(src)),
    what: 'kein CalDAV-/CardDAV-Endpunkt unter server/ (kein .well-known, kein PROPFIND-Handler)' },
  { where: 'long_a7', says: { en: /events both ways, tasks and shopping items through CalDAV reminders, and contacts it fetches over CardDAV/, de: /Termine in beide Richtungen, Aufgaben und Einkauf über CalDAV-Erinnerungen, Kontakte holt es per CardDAV/ },
    holds: (s) => s.caldavOutbound && /Tasks & Shopping/.test(s.caldavReminders) && s.carddavSync,
    what: 'CalDAV hin und zurueck, VTODO in Aufgaben/Einkauf, CardDAV-Abgleich (server/services/caldav-outbound.js, caldav-reminders-sync.js, cardav-sync.js)' },
  { where: 'long_a7', says: { en: /its ICS feed is enough/, de: /reicht sein ICS-Feed/ },
    holds: (s) => /^function getFeedToken\(/m.test(s.icsExport) && /^\s+getFeedToken,/m.test(s.icsExport),
    what: 'ICS-Export-Feed (server/services/ics-export.js getFeedToken)' },
  { where: 'long_a7', says: { en: /WebDAV storage for documents and backups/, de: /WebDAV-Ablage für Dokumente und Backups/ },
    holds: (s) => s.backupWebdav && /DOCUMENT_STORAGE_WEBDAV_URL=/.test(s.envExample),
    what: 'WebDAV fuer Backups und Dokumente (server/services/backup-webdav.js, .env.example DOCUMENT_STORAGE_WEBDAV_URL)' },
  { where: 'long_a8', says: { en: /Calendar, waste collection and birthdays come as ICS feeds/, de: /Kalender, Müllabfuhr und Geburtstage gibt es als ICS-Feeds/ },
    holds: (s) => /FEED_TOKEN_COLUMNS = new Set\(\['calendar_feed_token', 'waste_feed_token', 'birthday_feed_token', 'meal_feed_token'\]\)/.test(s.icsExport),
    what: 'die Feed-Tokens ueber ics-export.js (server/services/ics-export.js FEED_TOKEN_COLUMNS)' },
  { where: 'long_a8', says: { en: /Reminders can go to a webhook/, de: /Erinnerungen können an einen Webhook gehen/ },
    holds: (s) => s.webhookProvider,
    what: 'Webhook-Kanal (server/services/notification-providers/webhook.js)' },
  { where: 'long_a8', says: { en: /tokens you can limit to single modules, read or write/, de: /Tokens, die sich auf einzelne Module beschränken lassen, lesend oder schreibend/ },
    holds: (s) => /\[`\$\{key\}:read`, `\$\{key\}:write`\]/.test(s.scopes),
    what: 'Token-Scopes je Modul lesen/schreiben (server/scopes.js ALL_SCOPES)' },
];

/** Saetze, die nicht kommen duerfen: eine Store-App oder Offline-Schreiben zusagen. */
const FAQ_NEVER = [
  /available (in|on) the (App Store|Play Store)/i, /im (App|Play) Store erhältlich/,
  /works fully offline/i, /komplett offline/,
];

function serverSources(dir = resolve(ROOT, 'server')) {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = resolve(dir, e.name);
    if (e.isDirectory()) out.push(...serverSources(p));
    // .ts too: phase 2 puts server code in TypeScript (server/authorize/, server/table-owners.ts).
    else if (/\.(js|ts)$/.test(e.name)) out.push(readFileSync(p, 'utf8'));
  }
  return out;
}

function faqSources() {
  const src = (p) => readFileSync(resolve(ROOT, p), 'utf8');
  const has = (p) => existsSync(resolve(ROOT, p));
  return {
    manifest: src('public/manifest.json'),
    sw: src('public/sw.js'),
    friendlyErrorModule: appSourceAsJs('utils/friendly-error.ts'), // ohne Typen und Casts
    serverSources: serverSources(),
    caldavOutbound: has('server/services/caldav-outbound.js'),
    caldavReminders: src('server/services/caldav-reminders-sync.js'),
    carddavSync: has('server/services/cardav-sync.js'),
    icsExport: src('server/services/ics-export.js'),
    backupWebdav: has('server/services/backup-webdav.js'),
    envExample: src('.env.example'),
    webhookProvider: has('server/services/notification-providers/webhook.js'),
    scopes: src('server/scopes.js'),
  };
}

/** Alles, was an (16b) nicht stimmt, als lesbare Zeilen. */
function faqFindings(html, sources) {
  const found = [];
  for (const lang of ['en', 'de']) {
    const block = dictBlock(html, lang);
    for (const c of FAQ_CLAIMS) {
      const raw = dictValue(block, c.where);
      const text = raw === null ? '' : stripTags(unescapeJs(raw));
      if (!c.says[lang].test(text)) found.push(`${c.where} (${lang}) sagt nicht mehr ${c.says[lang]} - FAQ_CLAIMS nachziehen`);
      else if (!c.holds(sources)) found.push(`${c.where} (${lang}): haengt an ${c.what}, und das haelt nicht mehr`);
    }
    for (const [key, text] of dictEntries(block)) {
      for (const re of FAQ_NEVER) if (re.test(text)) found.push(`${key} (${lang}) sagt ${re}`);
    }
  }
  // Ohne JS steht das Markup: jede Frage auch dort, nicht nur im Woerterbuch.
  for (const n of [5, 6, 7, 8]) {
    if (!html.includes(`<dt data-t="long_q${n}">`) || !html.includes(`data-t="long_k${n}"`) || !html.includes(`data-t="long_a${n}"`)) found.push(`long_q${n}/long_a${n} fehlen im Markup`);
  }
  return found;
}

test('index.html: die Fragen 5-8 sagen nur, was der Code haelt', () => {
  assert.deepEqual(faqFindings(read('index.html'), faqSources()), []);
});

test('der Guard aus (16b) erkennt den Schaden, gegen den er gebaut ist', () => {
  const html = read('index.html');
  const real = faqSources();
  const hit = (list, re) => list.some((l) => re.test(l));
  // Offline-Schreiben zugesagt.
  // Seit S1 steht der Kernsatz als eigener Schluessel (long_k6) vor dem Rest.
  const offline = html.replace("long_k6:'For reading, yes.'", "long_k6:'Yes, it works fully offline.'");
  assert.notEqual(offline, html, 'Vorbedingung: long_k6 lautet so');
  assert.ok(hit(faqFindings(offline, real), /long_k6 \(en\) sagt \/works fully offline\/i/));
  // Der Code verliert, woran die Zusagen haengen.
  const noShopCache = { ...real, sw: real.sw.replace("'/shopping', ", '') };
  assert.notEqual(noShopCache.sw, real.sw, "Vorbedingung: '/shopping' steht in API_CACHE_WHITELIST");
  assert.ok(hit(faqFindings(html, noShopCache), /long_a6 \(de\): haengt an Read-only-Cache/), 'Offline-Guard blind');
  const davServer = { ...real, serverSources: [...real.serverSources, "app.use('/.well-known/caldav', dav);"] };
  assert.ok(hit(faqFindings(html, davServer), /long_a7 \(en\): haengt an kein CalDAV/), 'CalDAV-Server-Guard blind');
  const propfind = { ...real, serverSources: [...real.serverSources, "router.propfind('/dav/:user', handler);"] };
  assert.ok(hit(faqFindings(html, propfind), /long_a7 \(de\): haengt an kein CalDAV/), 'PROPFIND-Guard blind');
  const noFeed = { ...real, icsExport: real.icsExport.replace('function getFeedToken(', 'function getToken(') };
  assert.ok(hit(faqFindings(html, noFeed), /long_a7 \(en\): haengt an ICS-Export-Feed/), 'Feed-Guard blind');
  const noScopes = { ...real, scopes: real.scopes.replaceAll('`${key}:write`', '`${key}:all`') };
  assert.ok(hit(faqFindings(html, noScopes), /long_a8 \(de\): haengt an Token-Scopes/), 'Scope-Guard blind');
  const noWebhook = { ...real, webhookProvider: false };
  assert.ok(hit(faqFindings(html, noWebhook), /long_a8 \(en\): haengt an Webhook-Kanal/), 'Webhook-Guard blind');
  // Eine Frage verschwindet aus dem Markup.
  assert.ok(hit(faqFindings(html.replace('<dt data-t="long_q7">', '<dt>'), real), /long_q7\/long_a7 fehlen im Markup/));
});


// ── (17) Handwerk aus Runde 2 (R3) ──────────────────────────────────────────

/**
 * Keine Aufnahme mit PNG-src im Markup. Anlass: `.hero-float img` trug
 * `src="screenshots/tasks-light-mobile.png"` mit loading=lazy. Das
 * Woerterbuch-Skript mitten im Body loest ein erstes Layout aus, bevor
 * applyShots() am Dateiende Theme und Sprache waehlt - der Lazy-Loader sah das
 * Bild im ersten Bildschirm und holte die englische helle PNG (414 KB), auch im
 * Dark und auf Deutsch, in fuenf von acht Desktop-Laeufen (ein Wettlauf, also
 * nicht jedes Mal). Jede umschaltbare Aufnahme (`img.sc`) steht deshalb ohne
 * src da, ihre PNG lebt nur in der <noscript>-Kopie direkt dahinter, und eine
 * Regel blendet die src-lose Fassung ohne JS aus.
 */
function pngSrcFindings(page, html) {
  const found = [];
  const masked = maskNonMarkup(html).replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, (m) => m.replace(/[^\n]/g, ' '));
  for (const m of masked.matchAll(/<img\b[^>]*>/g)) {
    const src = (m[0].match(/\bsrc="([^"]+)"/) || [])[1];
    if (src && /\.png$/i.test(src)) found.push(`${page}: <img src="${src}"> ausserhalb von <noscript>`);
  }
  const plain = maskNonMarkup(html);
  for (const m of plain.matchAll(/<img\b[^>]*\bclass="sc\b[^"]*"[^>]*>/g)) {
    if (/\bsrc=/.test(m[0])) continue;
    const light = (m[0].match(/\bdata-light="([^"]+)"/) || [])[1];
    // Die Kopie folgt direkt (beim Hero hinter seinem Inline-Skript, das die
    // Maske zu Leerzeichen gemacht hat).
    const after = html.slice(m.index + m[0].length).replace(/^\s*<script>[\s\S]*?<\/script>/i, '');
    const copy = (after.match(/^\s*<noscript><img\b[^>]*\bsrc="([^"]+)"[^>]*><\/noscript>/) || [])[1];
    if (!copy) found.push(`${page}: ${light || 'Aufnahme'} ohne src und ohne <noscript>-Kopie dahinter`);
    else if (copy !== light) found.push(`${page}: <noscript>-Kopie zeigt ${copy}, das Bild ${light}`);
  }
  if (/<img\b[^>]*\bclass="sc\b[^"]*"(?![^>]*\bsrc=)[^>]*>/.test(plain)) {
    const hide = inlineStyles(html).flatMap((css) => [...eachRule(css)])
      .find((r) => !r.at.length && r.selector.split(',').map((x) => x.trim()).includes('html:not(.js) img.sc:not([src])'));
    if (!hide || !/display:\s*none/.test(hide.body)) found.push(`${page}: src-lose Aufnahmen stehen ohne JS als leere Kaesten (html:not(.js) img.sc:not([src]) fehlt)`);
  }
  return found;
}

/**
 * Jedes Motiv einmal. Die Aufgaben-Ansicht stand im Hero-Float UND in der
 * Planen-Karte, die Essenswoche in der Galerie UND in der Haushalt-Karte - der
 * zweite "Beleg" wiederholte den ersten. Gezaehlt wird das Modul der Aufnahme
 * (`meals-light-web` und `meals-light-mobile` sind dasselbe Motiv).
 */
// Gezaehlt werden ganze Aufnahmen (.sc mit data-light). Ein Ausschnitt
// (data-crop, scripts/build-screenshot-crops.mjs) ist ein Detail und darf ein
// Motiv wiederholen: seit S7 steht die Wand klein als Ausschnitt im Hero und
// gross als Aufnahme in #family - Silhouette und Beleg, nicht zweimal dasselbe
// Bild (catalogFamilyFindings haelt die grosse Fassung in #family).
function motifFindings(html) {
  const seen = new Map();
  const found = [];
  for (const m of maskNonMarkup(html).matchAll(/<img\b[^>]*\bdata-light="screenshots\/([a-z0-9-]+?)-light-(?:web|mobile)\.png"[^>]*>/g)) {
    const alt = (m[0].match(/\bdata-alt-t="([^"]+)"/) || [])[1] || '?';
    if (seen.has(m[1])) found.push(`Motiv ${m[1]} steht zweimal (${seen.get(m[1])}, ${alt})`);
    else seen.set(m[1], alt);
  }
  if (seen.size < 5) found.push(`nur ${seen.size} Motive gefunden - Muster veraltet?`);
  return found;
}

/**
 * Der Handoff-Punkt faehrt ueber den Pfeil, nicht ueber das Label. Bis Runde 2
 * mass measureHandoff() von Symbol-Mitte zu Symbol-Mitte, der Punkt lief also
 * quer durch den Text des ersten Schritts. Geometrisch belegt ist das nur im
 * Browser (Handoff-Probe in r3/); hier haelt die Suite die Bauweise, die es
 * moeglich macht: Start und Strecke kommen vom Pfeil, der Bezugsrahmen ist
 * .ho-flow, der Punkt steht an --ho-x/--ho-y.
 */
function handoffPathFindings(html) {
  const found = [];
  const fn = (html.match(/function measureHandoff\(row\)\{[\s\S]*?\n  \}/) || [])[0];
  if (!fn) return ['measureHandoff() nicht gefunden'];
  if (!/querySelector\('\.ho-flow > \.ho-arrow'\)/.test(fn)) found.push('measureHandoff() misst nicht vom Pfeil');
  if (/querySelectorAll\('\.ho-flow \.ho-ico'\)/.test(fn)) found.push('measureHandoff() misst wieder von Symbol zu Symbol (ueber das Label)');
  for (const v of ['--ho-x', '--ho-y', '--ho-dx', '--ho-dy']) if (!fn.includes(`'${v}'`)) found.push(`measureHandoff() setzt ${v} nicht`);
  const rules = inlineStyles(html).flatMap((css) => [...eachRule(css)]).filter((r) => !r.at.length);
  const flow = rules.find((r) => r.selector === '.ho-flow' && /position:\s*relative/.test(r.body));
  if (!flow) found.push('.ho-flow ist nicht der Bezugsrahmen des Punkts (position: relative fehlt)');
  const token = rules.find((r) => r.selector === 'html.js .ho-token');
  if (!token || !/left:\s*var\(--ho-x/.test(token.body) || !/top:\s*var\(--ho-y/.test(token.body)) found.push('der Punkt steht nicht an --ho-x/--ho-y');
  if (rules.some((r) => r.selector === '.ho-ico' && /position:\s*relative/.test(r.body))) found.push('.ho-ico ist wieder Bezugsrahmen - der Punkt startet dann im Symbol');
  return found;
}

/**
 * Die Modulkarte ueberspannt --rows Reihen; die letzte davon ist 1fr und nimmt
 * den Ueberschuss. Mit lauter auto-Reihen verteilte das Raster ihn gleich, und
 * aufgeklappt stand ein 92px-Loch zwischen Rezepte und Einkauf. repeat() nimmt
 * keine Rechnung aus einer Variable, deshalb stehen Zahl und Spurenliste
 * nebeneinander am Element - und muessen dasselbe sagen.
 */
function rowTrackFindings(html) {
  const found = [];
  const groups = [...maskNonMarkup(html).matchAll(/class="mod-group-body" style="([^"]*)"/g)];
  if (!groups.length) return ['keine .mod-group-body mit --rows gefunden - Muster veraltet?'];
  for (const [, style] of groups) {
    const rows = Number((style.match(/--rows:\s*(\d+)/) || [])[1]);
    const tracks = (style.match(/--row-tracks:\s*([^;]+)/) || [])[1];
    if (!rows) { found.push(`${style}: ohne --rows`); continue; }
    if (rows < 2) continue;
    if (!tracks) { found.push(`--rows: ${rows} ohne --row-tracks - der Ueberschuss verteilt sich wieder auf alle Reihen`); continue; }
    const list = tracks.trim().split(/\s+/);
    if (list.length !== rows) found.push(`--rows: ${rows}, aber --row-tracks nennt ${list.length} Spuren (${tracks.trim()})`);
    if (list[list.length - 1] !== '1fr' || list.slice(0, -1).some((t) => t !== 'auto')) found.push(`--row-tracks "${tracks.trim()}": erwartet auto ... auto 1fr`);
  }
  const rule = inlineStyles(html).flatMap((css) => [...eachRule(css)]).find((r) => !r.at.length && r.selector === '.mod-group-body' && /grid-template-rows:\s*var\(--row-tracks/.test(r.body));
  if (!rule) found.push('.mod-group-body liest --row-tracks nicht');
  return found;
}

/**
 * Eine Leiste fuer alle fuenf Seiten. Die Rechtsseiten zeichneten ihre eigene
 * (deckend, 81px, nicht fixiert, 14px-Knoepfe) unter einem Kommentar, der
 * schon "one header" versprach. Jetzt: <header class="site-bar"> mit .topbar,
 * .bar-row und .nav-logo auf jeder Seite, jede Bedienung darin ist eine
 * .nav-btn-Kapsel, und die Leiste selbst (.topbar) steht nur in site.css (Hoehe
 * --bar-h, Glas). Das Glas darf NICHT am <header> sitzen: backdrop-filter (wie
 * transform und filter) macht ein Element zum Bezugsrahmen seiner fixierten
 * Kinder, und die Install-Pille der Startseite steht fixiert IM Header - im
 * ersten Entwurf dieser Runde sprang sie so an den oberen Bildschirmrand.
 */
function sharedBarFindings(pages, siteCss, legalCss) {
  const found = [];
  for (const [page, html] of pages) {
    const heads = [...maskNonMarkup(html).matchAll(/<header class="([^"]*)"[\s\S]*?<\/header>/g)];
    const bar = heads.filter((h) => h[1] === 'site-bar');
    if (bar.length !== 1) { found.push(`${page}: ${bar.length}x <header class="site-bar"> statt einmal`); continue; }
    const block = bar[0][0];
    if (!/class="[^"]*\btopbar\b/.test(block)) found.push(`${page}: Leiste ohne .topbar`);
    if (!/class="[^"]*\bbar-row\b/.test(block)) found.push(`${page}: Leiste ohne .bar-row`);
    if (!/<a\b[^>]*class="nav-logo"/.test(block)) found.push(`${page}: Leiste ohne .nav-logo`);
    for (const c of block.matchAll(/<(a|button)\b([^>]*)>/g)) {
      const cls = (c[2].match(/class="([^"]*)"/) || [])[1] || '';
      // Die Install-Pille (.mobile-cta) steht mit im Banner-Landmark, schwebt
      // aber am Daumen und gehoert nicht zur Leiste.
      if (/\bnav-logo\b|\bmobile-cta\b/.test(cls)) continue;
      if (!/\bnav-btn\b/.test(cls) && !/href="#/.test(c[2])) found.push(`${page}: <${c[1]} class="${cls}"> in der Leiste ist keine .nav-btn`);
    }
  }
  const rules = [...eachRule(siteCss)];
  const bar = rules.find((r) => r.selector === '.topbar' && !r.at.length);
  if (!bar) found.push('site.css: .topbar fehlt');
  else {
    for (const [re, what] of [[/position:\s*fixed/, 'fest'], [/height:\s*var\(--bar-h\)/, 'Hoehe --bar-h'], [/background:\s*var\(--bar-glass-bg\)/, 'Glasflaeche'], [/(?:^|[;\s])backdrop-filter:\s*var\(--glass-blur\)/, 'Glas-Blur']]) {
      if (!re.test(bar.body)) found.push(`site.css: .topbar nicht ${what}`);
    }
  }
  // Die Zeile steht auf jeder Seite auf der Spalte der Startseite (Logo-x
  // gleich), nicht auf der Textspalte der Seite: bis Runde 2 sass das Logo der
  // Rechtsseiten am Desktop bei 334px statt 144px. --bar-maxw ist die zweite
  // Quelle fuer die 1200px von index.html - deshalb muessen beide gleich sein.
  const row = rules.find((r) => r.selector === '.topbar .bar-row' && !r.at.length);
  if (!row) found.push('site.css: .topbar .bar-row fehlt - die Zeile erbt die Spalte der Seite');
  else {
    if (!/max-width:\s*calc\(var\(--bar-maxw\)/.test(row.body)) found.push('site.css: .topbar .bar-row liest --bar-maxw nicht');
    if (!/padding-inline:\s*var\(--bar-pad/.test(row.body)) found.push('site.css: .topbar .bar-row liest --bar-pad nicht');
  }
  const barMax = (siteCss.match(/--bar-maxw:\s*([^;]+);/) || [])[1];
  const index = pages.find(([p]) => p === 'index.html');
  const indexMax = index && (inlineStyles(index[1]).join('\n').match(/--maxw:\s*([^;]+);/) || [])[1];
  if (index && barMax !== indexMax) found.push(`site.css: --bar-maxw (${barMax}) != index.html --maxw (${indexMax})`);
  const sheets = [['site.css', siteCss], ['legal.css', legalCss], ...pages.flatMap(([p, h]) => inlineStyles(h).map((css) => [p, css]))];
  for (const [where, css] of sheets) {
    for (const r of eachRule(css)) {
      if (!r.selector.split(',').some((x) => x.trim() === '.site-bar')) continue;
      for (const [n, v] of declarations(r.body)) {
        if (/^(?:-webkit-)?backdrop-filter$|^transform$|^filter$|^contain$|^will-change$/.test(n) && v !== 'none') found.push(`${where}: .site-bar { ${n}: ${v} } - der Header wird Bezugsrahmen der fixierten Install-Pille`);
      }
    }
  }
  for (const r of eachRule(legalCss)) {
    if (/header\.top|\.back-link|\.lang-link|\.theme-btn|\.top-actions/.test(r.selector)) found.push(`legal.css: eigene Kopfleiste zurueck (${r.selector})`);
    for (const sel of r.selector.split(',').map((x) => x.trim())) {
      if (!r.at.length && SHARED_SELECTORS.includes(sel)) found.push(`legal.css: ${sel} steht schon in site.css`);
    }
  }
  return found;
}

/**
 * Glas nur, wo es darf. Die App schaltet unter prefers-reduced-transparency und
 * prefers-contrast: more alle Glasflaechen deckend und ohne Blur (tokens.css,
 * Abschnitt "Accessibility"); die Website hatte keinen der beiden Faelle. Die
 * Fallbacks muessen auch den Media-Zwilling der Dark-Liste schlagen (dessen
 * Selektor ist spezifischer als :root), und jeder backdrop-filter der Site muss
 * --glass-blur lesen, sonst erreicht ihn der Schalter nicht.
 */
function glassFallbackFindings(siteCss, sheets) {
  const found = [];
  const rules = [...eachRule(siteCss)];
  for (const q of ['prefers-reduced-transparency:\\s*reduce', 'prefers-contrast:\\s*more']) {
    const r = rules.find((x) => x.at.some((a) => new RegExp(q).test(a)) && /--glass-bg/.test(x.body));
    if (!r) { found.push(`site.css: kein Glas-Fallback unter (${q.replace('\\s*', ' ')})`); continue; }
    const sels = r.selector.split(',').map((x) => x.trim());
    if (!sels.includes(':root') || !sels.includes(':root:not([data-theme="light"])')) found.push(`site.css: Fallback (${q.replace('\\s*', ' ')}) schlaegt nicht beide Dark-Listen (Selektoren: ${r.selector})`);
    const d = Object.fromEntries(declarations(r.body));
    if (d['--glass-bg'] !== 'var(--surface)') found.push(`site.css: Fallback (${q.replace('\\s*', ' ')}) laesst --glass-bg durchscheinend (${d['--glass-bg']})`);
    // Die Leiste liest seit S11 ihr eigenes, dichteres Glas (--bar-glass-bg).
    if (d['--bar-glass-bg'] !== 'var(--surface)') found.push(`site.css: Fallback (${q.replace('\\s*', ' ')}) laesst --bar-glass-bg durchscheinend (${d['--bar-glass-bg']})`);
    if (d['--glass-blur'] !== 'none') found.push(`site.css: Fallback (${q.replace('\\s*', ' ')}) laesst den Blur an (${d['--glass-blur']})`);
  }
  for (const { where, css } of sheets) {
    for (const r of eachRule(css)) {
      for (const [n, v] of declarations(r.body)) {
        if (/^(?:-webkit-)?backdrop-filter$/.test(n) && v !== 'var(--glass-blur)' && v !== 'none') found.push(`${where}: ${r.selector} { ${n}: ${v} } liest --glass-blur nicht`);
      }
    }
  }
  return found;
}

/** Die Plattformkarte hebt sich hoechstens 1px (App: translateY(-1px)), nicht 4px. */
function platLiftFindings(html) {
  const found = [];
  for (const r of inlineStyles(html).flatMap((css) => [...eachRule(css)])) {
    if (!/\.plat-card:hover$/.test(r.selector.trim())) continue;
    const m = r.body.match(/translateY\(\s*-?(\d+(?:\.\d+)?)px\s*\)/);
    if (m && Number(m[1]) > 1) found.push(`${r.selector} hebt die Karte ${m[1]}px an`);
  }
  return found;
}

/**
 * Die Leistenknoepfe verlieren auf dem Telefon ihre Beschriftung nur sichtbar -
 * mit display:none hiess der GitHub-Link "★ 1.6k". Seit der Rahmen-Runde
 * stehen die Regeln in site.css (GitHub und Installieren).
 */
function ghNameFindings(cssList) {
  return cssList.flatMap((css) => [...eachRule(css)])
    .filter((r) => /\.nav-gh span|\.nav-gh-label|\.nav-install-label|\.nav-lang-label|#gh-stars-nav/.test(r.selector) && /display:\s*none/.test(r.body))
    .map((r) => `${r.selector} nimmt dem Leistenknopf den Namen (display: none)`);
}

function siteSheets() {
  const sheets = [{ where: 'assets/site.css', css: read('assets/site.css') }, { where: 'assets/legal.css', css: read('assets/legal.css') }];
  for (const p of PAGES) for (const css of inlineStyles(read(p))) sheets.push({ where: p, css });
  return sheets;
}

test('docs: keine Aufnahme laedt ihre PNG ausserhalb von <noscript>', () => {
  assert.deepEqual(PAGES.flatMap((p) => pngSrcFindings(p, read(p))), []);
});

test('index.html: jedes Motiv steht einmal auf der Seite', () => {
  assert.deepEqual(motifFindings(read('index.html')), []);
});

test('index.html: der Handoff-Punkt faehrt vom Pfeil, und die Modulkarte laesst kein Loch', () => {
  const html = read('index.html');
  assert.deepEqual([...handoffPathFindings(html), ...rowTrackFindings(html)], []);
});

test('docs: alle fuenf Seiten tragen die eine Leiste aus site.css', () => {
  assert.deepEqual(sharedBarFindings(PAGES.map((p) => [p, read(p)]), read('assets/site.css'), read('assets/legal.css')), []);
});

test('site.css: das Glas hat die Fallbacks der App, und jeder Blur haengt am Schalter', () => {
  assert.deepEqual(glassFallbackFindings(read('assets/site.css'), siteSheets()), []);
});

test('index.html: die Plattformkarte hebt sich wie die App, der GitHub-Knopf behaelt seinen Namen', () => {
  const html = read('index.html');
  assert.deepEqual([...platLiftFindings(html), ...ghNameFindings([read('assets/site.css'), ...inlineStyles(html)])], []);
});

test('die Guards aus (17) erkennen den Schaden, gegen den sie gebaut sind', () => {
  const html = read('index.html');
  const hit = (list, re) => list.some((l) => re.test(l));
  // Bildlast: das alte PNG-src am Hero-Float, und eine Kopie, die fehlt oder abweicht.
  const floatPng = html.replace('<img class="sc" data-light="screenshots/shopping-light-mobile.png"', '<img class="sc" src="screenshots/shopping-light-mobile.png" data-light="screenshots/shopping-light-mobile.png"');
  assert.notEqual(floatPng, html, 'Vorbedingung: Hero-Float mit data-light shopping');
  assert.ok(hit(pngSrcFindings('index.html', floatPng), /src="screenshots\/shopping-light-mobile\.png"> ausserhalb/));
  const noCopy = html.replace(/(data-alt-t="alt_f_tasks_m"[^>]*>)\s*<noscript>[\s\S]*?<\/noscript>/, '$1');
  assert.notEqual(noCopy, html);
  assert.ok(hit(pngSrcFindings('index.html', noCopy), /tasks-light-mobile\.png ohne src und ohne <noscript>-Kopie/));
  const wrongCopy = html.replace('<noscript><img class="sc feat-phone" src="screenshots/recipes-light-mobile.png"', '<noscript><img class="sc feat-phone" src="screenshots/meals-light-mobile.png"');
  assert.notEqual(wrongCopy, html);
  assert.ok(hit(pngSrcFindings('index.html', wrongCopy), /Kopie zeigt screenshots\/meals-light-mobile\.png/));
  const noHide = html.replace('html:not(.js) #heroShot, html:not(.js) img.sc:not([src]) { display: none; }', 'html:not(.js) #heroShot { display: none; }');
  assert.notEqual(noHide, html);
  assert.ok(hit(pngSrcFindings('index.html', noHide), /leere Kaesten/));
  // Motive: das Aufgaben-Telefon zurueck in den Hero, die Essenswoche zurueck in die Haushalt-Karte.
  const dupTasks = html.replace('data-light="screenshots/shopping-light-mobile.png" data-dark="screenshots/shopping-dark-mobile.png" alt="Yuvomi shopping list on mobile" data-alt-t="alt_hero_m"', 'data-light="screenshots/tasks-light-mobile.png" data-dark="screenshots/tasks-dark-mobile.png" alt="Yuvomi tasks on mobile" data-alt-t="alt_hero_m"');
  assert.notEqual(dupTasks, html);
  assert.ok(hit(motifFindings(dupTasks), /Motiv tasks steht zweimal/));
  const dupMeals = html.replace('data-light="screenshots/recipes-light-mobile.png" data-dark="screenshots/recipes-dark-mobile.png"', 'data-light="screenshots/meals-light-mobile.png" data-dark="screenshots/meals-dark-mobile.png"');
  assert.notEqual(dupMeals, html);
  assert.ok(hit(motifFindings(dupMeals), /Motiv meals steht zweimal/));
  // Handoff: die alte Messung von Symbol zu Symbol, und der Punkt wieder im Symbol verankert.
  const oldPath = html.replace("row.querySelector('.ho-flow > .ho-arrow')", "row.querySelectorAll('.ho-flow .ho-ico')[0]").replace('    .ho-flow { position: relative; }\n', '    .ho-ico { position: relative; }\n');
  assert.notEqual(oldPath, html);
  const hp = handoffPathFindings(oldPath);
  assert.ok(hit(hp, /misst nicht vom Pfeil/) && hit(hp, /Bezugsrahmen/) && hit(hp, /startet dann im Symbol/), hp.join(' | '));
  // Raster: ohne Spurenliste, und mit einer, die nicht zur Zahl passt.
  const noTracks = html.replace('style="--rows: 2; --row-tracks: auto 1fr"', 'style="--rows: 2"');
  assert.notEqual(noTracks, html);
  assert.ok(hit(rowTrackFindings(noTracks), /--rows: 2 ohne --row-tracks/));
  const badTracks = html.replace('style="--rows: 3; --row-tracks: auto auto 1fr"', 'style="--rows: 3; --row-tracks: auto 1fr"');
  assert.notEqual(badTracks, html);
  assert.ok(hit(rowTrackFindings(badTracks), /nennt 2 Spuren/));
  // Leiste: die alte Kopfzeile der Rechtsseiten und ihre Regeln in legal.css.
  const pages = PAGES.map((p) => [p, read(p)]);
  const oldHead = pages.map(([p, h]) => [p, p === 'privacy.html' ? h.replace('<header class="site-bar">', '<header class="top">') : h]);
  assert.ok(hit(sharedBarFindings(oldHead, read('assets/site.css'), read('assets/legal.css')), /privacy\.html: 0x <header class="site-bar">/));
  const oldBtn = pages.map(([p, h]) => [p, p === 'datenschutz.html' ? h.replace('<a href="privacy.html" class="nav-btn" hreflang="en"', '<a href="privacy.html" class="lang-link" hreflang="en"') : h]);
  assert.notDeepEqual(oldBtn, pages, 'Vorbedingung: datenschutz.html traegt den Sprachlink als .nav-btn');
  assert.ok(hit(sharedBarFindings(oldBtn, read('assets/site.css'), read('assets/legal.css')), /datenschutz\.html: <a class="lang-link"> in der Leiste ist keine \.nav-btn/));
  const legalOld = read('assets/legal.css') + '\nheader.top { background: var(--surface); padding: 18px 0; }\n.nav-logo { font-size: 18px; }\n';
  const lf = sharedBarFindings(pages, read('assets/site.css'), legalOld);
  assert.ok(hit(lf, /eigene Kopfleiste zurueck/) && hit(lf, /legal\.css: \.nav-logo steht schon/), lf.join(' | '));
  const opaque = read('assets/site.css').replace('  background: var(--bar-glass-bg);\n  -webkit-backdrop-filter: var(--glass-blur); backdrop-filter: var(--glass-blur);\n  border-bottom', '  background: var(--surface);\n  border-bottom');
  assert.notEqual(opaque, read('assets/site.css'));
  assert.ok(hit(sharedBarFindings(pages, opaque, read('assets/legal.css')), /nicht Glasflaeche/));
  // Der erste Entwurf dieser Runde: das Glas am <header> - die Pille sprang nach oben.
  const onHeader = read('assets/site.css') + '\n.site-bar { -webkit-backdrop-filter: var(--glass-blur); backdrop-filter: var(--glass-blur); }\n';
  assert.ok(hit(sharedBarFindings(pages, onHeader, read('assets/legal.css')), /Bezugsrahmen der fixierten Install-Pille/));
  const noTop = pages.map(([p, h]) => [p, p === 'impressum.html' ? h.replace('<nav class="topbar" ', '<nav ') : h]);
  assert.notDeepEqual(noTop, pages, 'Vorbedingung: impressum.html traegt <nav class="topbar">');
  assert.ok(hit(sharedBarFindings(noTop, read('assets/site.css'), read('assets/legal.css')), /impressum\.html: Leiste ohne \.topbar/));
  // Zeilenkante: die Regel fehlt (Rechtsseiten zurueck auf 820px), oder die
  // Startseite wird breiter und --bar-maxw bleibt stehen.
  const noRow = read('assets/site.css').replace(/\n\.topbar \.bar-row \{[^}]*\}/, '');
  assert.notEqual(noRow, read('assets/site.css'));
  assert.ok(hit(sharedBarFindings(pages, noRow, read('assets/legal.css')), /\.topbar \.bar-row fehlt/));
  const wider = pages.map(([p, h]) => [p, p === 'index.html' ? h.replace(':root { --maxw: 1200px; }', ':root { --maxw: 1280px; }') : h]);
  assert.notDeepEqual(wider, pages);
  assert.ok(hit(sharedBarFindings(wider, read('assets/site.css'), read('assets/legal.css')), /--bar-maxw \(1200px\) != index\.html --maxw \(1280px\)/));
  // Glas: ein Fallback fehlt, einer schlaegt den Media-Zwilling nicht, und ein Blur als Literal.
  const site = read('assets/site.css');
  const noRt = site.replace('@media (prefers-reduced-transparency: reduce)', '@media (prefers-reduced-motion: reduce)');
  assert.notEqual(noRt, site);
  assert.ok(hit(glassFallbackFindings(noRt, []), /kein Glas-Fallback unter \(prefers-reduced-transparency/));
  const weak = site.replace('@media (prefers-contrast: more) {\n  :root, :root:not([data-theme="light"]) {', '@media (prefers-contrast: more) {\n  :root {');
  assert.notEqual(weak, site);
  assert.ok(hit(glassFallbackFindings(weak, []), /schlaegt nicht beide Dark-Listen/));
  assert.ok(hit(glassFallbackFindings(site, [{ where: 'x', css: '.time-badge { backdrop-filter: blur(18px); }' }]), /liest --glass-blur nicht/));
  // Die Leiste bleibt unter mehr Kontrast durchscheinend: ihr eigenes Glas fehlt im Fallback.
  const barSeeThrough = site.replace(/(@media \(prefers-contrast: more\) \{[^}]*?)\n\s*--bar-glass-bg: var\(--surface\);/, '$1');
  assert.notEqual(barSeeThrough, site);
  assert.ok(hit(glassFallbackFindings(barSeeThrough, []), /prefers-contrast: more\) laesst --bar-glass-bg durchscheinend/));
  // Karte und GitHub-Name: der alte 4px-Hub und das alte display:none.
  const lift = html.replace('.plat-card:hover { transform: translateY(-1px);', '.plat-card:hover { transform: translateY(-4px);');
  assert.notEqual(lift, html);
  assert.ok(hit(platLiftFindings(lift), /hebt die Karte 4px/));
  // Seit S4 (Critique 2026-10-30) auf jeder Breite nur das Symbol: die Regel steht ohne Medienabfrage.
  const nameless = site.replace('\n.nav-gh-label { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }', '\n.nav-gh-label { display: none; }');
  assert.notEqual(nameless, site);
  assert.ok(hit(ghNameFindings([nameless]), /nimmt dem Leistenknopf den Namen/));
});

// ── (18) Ein Seitenrahmen: dieselbe Kopf- und Fussleiste auf allen fuenf Seiten ──
/**
 * Anlass (Critique 2026-10-24): vier Kopfleisten-, drei Fusszeilen- und drei
 * Sprachknopf-Varianten. "Install" fuehrte in der Leiste der Startseite zu zwei
 * Zielen, der Theme-Knopf kam nach dem ersten Klick nie mehr auf "System"
 * zurueck, und der zugaengliche Name des Sprachknopfs ("Auf Deutsch
 * umschalten") begann nicht mit dem sichtbaren "DE" (SC 2.5.3).
 *
 * Verglichen wird das Geruest: Elemente, Klassen, IDs und Ziele - ohne Text,
 * Namen und Sprachattribute (die Rechtsseiten sprechen je eine Sprache, index
 * und install uebersetzen). Was eine Seite weglassen darf, steht hier:
 * Sprungmenue, Fortschrittslinie und Install-Pille (nur die Startseite), der
 * Sprachknopf (nur impressum.html - es gibt keine zweite Fassung). Die
 * Metazeile der Fusszeile ist inhaltlich seitenweise (Version oder Copyright).
 */
const LANG_OPTIONAL = ['impressum.html'];

function shellSkeleton(block) {
  return block
    .replace(/<div class="nav-progress"[\s\S]*?<\/div>\s*/, '')
    .replace(/<details class="nav-jump"[\s\S]*?<\/details>\s*/, '')
    .replace(/<a href="install\.html" class="mobile-cta"[\s\S]*?<\/a>\s*/, '')
    .replace(/<div class="nav-lang" id="langSeg"[\s\S]*?<\/div>\s*/, '')
    .replace(/<span class="foot-meta">[\s\S]*?<\/span>(?=\s*<span data-t="foot_madewith")/, '<span class="foot-meta"></span>')
    .replace(/>[^<]*</g, '><')
    .replace(/\s(?:aria-label|title|lang|hreflang|data-href-en|data-href-de|aria-current)="[^"]*"/g, '')
    .replace(/href="#top"/g, 'href="index.html"')
    .replace(/href="#/g, 'href="index.html#')
    .replace(/datenschutz\.html/g, 'privacy.html')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Das Sprachsegment einer Leiste: EN links, DE rechts, je ein eigenes
 * Element mit lang und sichtbarem Kuerzel; genau eins ist die gelesene
 * Sprache (aria-pressed="true" auf den uebersetzten Seiten, aria-current an
 * Text auf den Rechtsseiten), das andere schaltet (Knopf mit
 * aria-pressed="false" oder Link mit hreflang). Ein Name, wenn es einen gibt,
 * beginnt mit dem Sichtbaren (SC 2.5.3).
 */
function langSegmentFindings(page, head) {
  const found = [];
  const seg = head.match(/<div class="nav-lang" id="langSeg"([^>]*)>([\s\S]*?)<\/div>/);
  if (!seg) { if (!LANG_OPTIONAL.includes(page)) found.push(`${page}: Leiste ohne Sprachsegment (#langSeg)`); return found; }
  if (!/\brole="group"/.test(seg[1]) || !/\baria-label="[^"]+"/.test(seg[1])) found.push(`${page}: Sprachsegment ohne role="group" und Namen`);
  const opts = [...seg[2].matchAll(/<(a|button|span)\b([^>]*)>([^<]*)<\/\1>/g)];
  if (opts.length !== 2) { found.push(`${page}: Sprachsegment mit ${opts.length} statt zwei Elementen`); return found; }
  if (opts.map((o) => o[3].trim()).join('|') !== 'EN|DE') found.push(`${page}: Sprachsegment zeigt nicht EN|DE (${opts.map((o) => o[3].trim()).join('|')})`);
  let current = 0;
  for (const [, tag, attrs, text] of opts) {
    if (!/\bclass="nav-btn"/.test(attrs)) found.push(`${page}: Segment ${text.trim()} ohne class="nav-btn"`);
    if (!new RegExp(`\\blang="${text.trim().toLowerCase()}"`).test(attrs)) found.push(`${page}: Segment ${text.trim()} nennt seine Sprache nicht (lang)`);
    const name = (attrs.match(/aria-label="([^"]*)"/) || [])[1];
    if (name !== undefined && !name.startsWith(text.trim())) found.push(`${page}: Name "${name}" beginnt nicht mit dem sichtbaren "${text.trim()}" (SC 2.5.3)`);
    const isCur = /aria-pressed="true"/.test(attrs) || /aria-current="(?:true|page)"/.test(attrs);
    if (isCur) current += 1;
    if (tag === 'button' && !/\btype="button"/.test(attrs)) found.push(`${page}: Segment ${text.trim()} ohne type="button"`);
    if (tag === 'button' && !/aria-pressed="(?:true|false)"/.test(attrs)) found.push(`${page}: Segment ${text.trim()} ohne aria-pressed`);
    if (tag === 'a' && !/\bhreflang="/.test(attrs)) found.push(`${page}: Segment-Link ${text.trim()} ohne hreflang`);
    if (tag === 'span' && !isCur) found.push(`${page}: Segment ${text.trim()} ist Text, aber nicht die gelesene Sprache`);
  }
  if (current !== 1) found.push(`${page}: Sprachsegment mit ${current} gelesenen Sprachen statt einer`);
  return found;
}

/**
 * Die Seite schaltet die Sprache nur, wenn eine ANDERE gewaehlt wurde: der
 * Klick auf das gedrueckte Segment tut nichts.
 */
function langSwitchFindings(page, html) {
  const body = stripComments(html);
  if (!/id="langSeg"[^>]*>\s*<button/.test(body)) return [];
  const h = (body.match(/getElementById\('langSeg'\)\.addEventListener\('click',[^\n]*/) || [''])[0];
  if (!h) return [`${page}: kein Klick-Handler am Sprachsegment`];
  if (!/getAttribute\('data-lang'\) === lang\) return/.test(h)) return [`${page}: der Klick auf die gelesene Sprache schaltet trotzdem`];
  if (/lang === 'en' \? 'de' : 'en'/.test(h)) return [`${page}: das Segment schaltet wie ein Umschalter hin und her`];
  return [];
}

function siteShellFindings(pages, siteCss, siteJs) {
  const found = [];
  const sk = {};
  for (const [page, html] of pages) {
    const masked = stripComments(html);
    const head = masked.match(/<header class="site-bar">[\s\S]*?<\/header>/);
    const foot = masked.match(/<footer class="site-foot">[\s\S]*?<\/footer>/g) || [];
    if (!head) { found.push(`${page}: keine <header class="site-bar">`); continue; }
    if (foot.length !== 1) { found.push(`${page}: ${foot.length}x <footer class="site-foot"> statt einmal`); continue; }
    if (/<footer(?![^>]*class="site-foot")/.test(masked)) found.push(`${page}: eine zweite Fusszeile neben .site-foot`);
    sk[page] = { head: shellSkeleton(head[0]), foot: shellSkeleton(foot[0]) };
    // Sprache: ein Segment aus ZWEI Bedienelementen (S7). Bis dahin war es
    // EIN Knopf im Segment-Kostuem, und der Klick auf die erhabene, gelesene
    // Sprache schaltete um (Re-Critique 2026-10-30, P1).
    for (const f of langSegmentFindings(page, head[0])) found.push(f);
    // Ein Label, ein Ziel: "Install" der Leiste fuehrt nach install.html, und
    // das Sprungmenue traegt keinen zweiten Install-Eintrag.
    const inst = head[0].match(/<a href="([^"]*)" class="nav-btn nav-install"/);
    if (!inst || inst[1] !== 'install.html') found.push(`${page}: der Install-Knopf der Leiste fuehrt nicht nach install.html`);
    const jump = head[0].match(/<details class="nav-jump"[\s\S]*?<\/details>/);
    if (jump && />\s*Install[^<]*</i.test(jump[0])) found.push(`${page}: das Sprungmenue nennt ein zweites "Install"-Ziel`);
    // Das Theme gehoert site.js: keine Seite schreibt es selbst (dort fehlte "System").
    // Mit defer (S7): am Ende des Body blockierte es den Parser vor dem
    // Seitenskript. Das Theme haengt nicht daran, es setzt das Kopfskript.
    if (!/<script src="assets\/site\.js"( defer)?><\/script>/.test(masked)) found.push(`${page}: laedt assets/site.js nicht`);
    else if (!/<script src="assets\/site\.js" defer><\/script>/.test(masked)) found.push(`${page}: laedt assets/site.js ohne defer (blockiert den Parser)`);
    if (/lsSet\('theme'|setItem\('yuvomi-theme'/.test(masked)) found.push(`${page}: schreibt das Theme selbst statt ueber assets/site.js`);
    if (!/id="themeBtn"[^>]*data-mode="system"/.test(head[0])) found.push(`${page}: Theme-Knopf ohne data-mode="system"`);
    for (const f of langSwitchFindings(page, html)) found.push(f);
  }
  // Derselbe Install-Knopf auf jeder Seite (S7): aria-current="page" auf
  // install.html ist Semantik, kein eigenes Aussehen - die Toenung aus S8
  // machte die Leiste dort zur einzigen abweichenden.
  for (const r of eachRule(siteCss)) {
    if (/aria-current/.test(r.selector) && /\.nav-(?:btn|install)\b/.test(r.selector) && !/\.nav-lang/.test(r.selector) && /background/.test(r.body)) {
      found.push(`site.css: ${r.selector} gibt der Leiste der aktuellen Seite ein eigenes Aussehen`);
    }
  }
  if (!/aria-pressed/.test(siteJs) || !/#langSeg/.test(siteJs)) found.push('site.js: zieht aria-pressed des Sprachsegments nicht nach');
  const ref = sk['index.html'];
  for (const [page] of pages) {
    if (!sk[page] || !ref || page === 'index.html') continue;
    if (sk[page].head !== ref.head) found.push(`${page}: Kopfleiste weicht vom Geruest der Startseite ab`);
    if (sk[page].foot !== ref.foot) found.push(`${page}: Fusszeile weicht vom Geruest der Startseite ab`);
  }
  if (!/ORDER = \['system', 'light', 'dark'\]/.test(siteJs)) found.push('site.js: kein Zyklus System -> Hell -> Dunkel');
  if (!/removeItem\(KEY\)/.test(siteJs)) found.push('site.js: "System" loescht den gespeicherten Wert nicht');
  const vt = [...eachRule(siteCss)];
  if (!/@media \(prefers-reduced-motion: no-preference\)\s*\{\s*@view-transition\s*\{\s*navigation:\s*auto;/.test(siteCss)) found.push('site.css: @view-transition fehlt oder laeuft auch unter reduced motion');
  if (!vt.some((r) => r.selector === '.topbar' && /view-transition-name:\s*site-bar/.test(r.body))) found.push('site.css: die Leiste hat keinen view-transition-name');
  return found;
}

test('docs: ein Seitenrahmen - Kopf- und Fussleiste, Sprach- und Theme-Knopf gleich auf allen fuenf Seiten', () => {
  assert.deepEqual(siteShellFindings(PAGES.map((p) => [p, read(p)]), read('assets/site.css'), read('assets/site.js')), []);
});

test('der Rahmen-Guard erkennt den Schaden, gegen den er gebaut ist', () => {
  const pages = PAGES.map((p) => [p, read(p)]);
  const css = read('assets/site.css'), js = read('assets/site.js');
  const hit = (list, re) => list.some((l) => re.test(l));
  const swap = (page, from, to) => pages.map(([p, h]) => [p, p === page ? h.replace(from, to) : h]);
  // install.html verliert den GitHub-Knopf: Geruest weicht ab.
  const noGh = swap('install.html', /\s*<a href="https:\/\/github\.com\/ulsklyc\/yuvomi" class="nav-btn nav-gh"[\s\S]*?<\/a>/, '');
  assert.notDeepEqual(noGh, pages);
  assert.ok(hit(siteShellFindings(noGh, css, js), /install\.html: Kopfleiste weicht ab|install\.html: Kopfleiste weicht vom Geruest/));
  // Die alte Fusszeile der Rechtsseiten.
  const oldFoot = swap('privacy.html', '<footer class="site-foot">', '<footer class="bot">');
  assert.ok(hit(siteShellFindings(oldFoot, css, js), /privacy\.html: 0x <footer class="site-foot">/));
  // Ein Name, der nicht mit dem Sichtbaren beginnt (2.5.3), und das fehlende Segment.
  const oldName = swap('index.html', 'title="Auf Deutsch lesen">DE</button>', 'title="Auf Deutsch lesen" aria-label="Auf Deutsch umschalten">DE</button>');
  assert.notDeepEqual(oldName, pages);
  assert.ok(hit(siteShellFindings(oldName, css, js), /index\.html: Name "Auf Deutsch umschalten" beginnt nicht mit dem sichtbaren "DE"/));
  const noLang = swap('privacy.html', /<div class="nav-lang" id="langSeg"[\s\S]*?<\/div>\s*/, '');
  assert.notDeepEqual(noLang, pages);
  assert.ok(hit(siteShellFindings(noLang, css, js), /privacy\.html: Leiste ohne Sprachsegment/));
  // Der Stand vor S7: EIN Knopf im Segment-Kostuem, der hin und her schaltet,
  // und die Toenung des Install-Knopfs auf install.html.
  const toggle = swap('index.html', /<div class="nav-lang" id="langSeg"[\s\S]*?<\/div>/, '<div class="nav-lang" id="langSeg" role="group" aria-label="Language"><button class="nav-btn" type="button" lang="de" data-lang="de" aria-pressed="false">DE</button></div>');
  assert.notDeepEqual(toggle, pages);
  assert.ok(hit(siteShellFindings(toggle, css, js), /index\.html: Sprachsegment mit 1 statt zwei Elementen/));
  const both = swap('install.html', 'data-lang="de" aria-pressed="false"', 'data-lang="de" aria-pressed="true"');
  assert.notDeepEqual(both, pages);
  assert.ok(hit(siteShellFindings(both, css, js), /install\.html: Sprachsegment mit 2 gelesenen Sprachen/));
  const flip = swap('index.html', "if (!b || b.getAttribute('data-lang') === lang) return; lang = b.getAttribute('data-lang');", "if (!b) return; lang = lang === 'en' ? 'de' : 'en';");
  assert.notDeepEqual(flip, pages);
  assert.ok(hit(siteShellFindings(flip, css, js), /index\.html: der Klick auf die gelesene Sprache schaltet trotzdem/));
  const tint = css + '\n.nav-btn[aria-current="page"], .nav-btn[aria-current="page"]:hover {\n  background: var(--accent-soft); color: var(--accent-on-soft); }\n';
  assert.ok(hit(siteShellFindings(pages, tint, js), /gibt der Leiste der aktuellen Seite ein eigenes Aussehen/));
  // Install mit zwei Zielen: der alte Sprungmenue-Eintrag.
  const twoInstall = swap('index.html', 'data-t="jump_install">Where it runs<', 'data-t="jump_install">Install it<');
  assert.notDeepEqual(twoInstall, pages);
  assert.ok(hit(siteShellFindings(twoInstall, css, js), /zweites "Install"-Ziel/));
  // Der alte Umschalter: eine Seite schreibt hell/dunkel selbst.
  const oldToggle = swap('install.html', "lsSet('lang', lang); applyLang(); });", "lsSet('lang', lang); applyLang(); });\n    lsSet('theme', 'dark');");
  assert.notDeepEqual(oldToggle, pages);
  assert.ok(hit(siteShellFindings(oldToggle, css, js), /install\.html: schreibt das Theme selbst/));
  // site.js ohne "System", site.css ohne Bremse unter reduced motion.
  assert.ok(hit(siteShellFindings(pages, css, js.replace("ORDER = ['system', 'light', 'dark']", "ORDER = ['light', 'dark']")), /kein Zyklus/));
  const always = css.replace('@media (prefers-reduced-motion: no-preference) {\n  @view-transition', '@media all {\n  @view-transition');
  assert.notEqual(always, css);
  assert.ok(hit(siteShellFindings(pages, always, js), /laeuft auch unter reduced motion/));
});

/* ============================================================================
 * (19) Platz und Rhythmus (S2, 2026-10-24).
 *
 * Die Sektionen der Startseite standen auf festen Desktop-Werten (88, 96, 100,
 * 110px, jede ein eigenes Literal), das Telefon behielt fast alles davon. Die
 * Skala in site.css fliesst vom Telefon zum Schirm; eine Sektion, die wieder
 * eigene Pixel schreibt, faellt hier auf. Nur `padding-bottom` darf unter einer
 * Breitenabfrage ein Literal tragen (die Galerie endet am Telefon knapp, weil
 * ihr Telefonbild schon Rand mitbringt).
 *
 * Der Nach-oben-Knopf lebte in drei Stylesheets und vier Inline-Skripten mit
 * zwei Schwellen, und am Telefon schwebte er auf der Startseite als zweite
 * Pille ueber der Install-Pille (zusammen 17 % des Bildschirms).
 * ========================================================================== */
const RHYTHM_SECTIONS = {
  'index.html': ['.gallery', '.swap', '.handoff', '.family', '.showcase', '.yours', '.platforms', '.longevity', '.cta'],
  'install.html': ['section'],
};

function rhythmFindings(pages, siteCss, siteJs) {
  const found = [];
  for (const step of ['--sec-s', '--sec-m', '--sec-l']) {
    if (!new RegExp(`${step}:\\s*clamp\\(`).test(siteCss)) found.push(`site.css: ${step} fehlt oder fliesst nicht (clamp)`);
  }
  for (const [page, html] of pages) {
    const want = RHYTHM_SECTIONS[page];
    if (!want) continue;
    const reads = new Set();
    for (const css of inlineStyles(html)) {
      for (const r of eachRule(css)) {
        if (r.at.some((a) => /print/.test(a))) continue;
        for (const sel of r.selector.split(',').map((x) => x.trim())) {
          if (!want.includes(sel)) continue;
          for (const [n, v] of declarations(r.body)) {
            if (!/^padding(?:-top|-bottom|-block)?$/.test(n)) continue;
            if (n === 'padding-bottom' && r.at.length) continue;
            if (/var\(--sec-[slm]\)/.test(v)) { reads.add(sel); continue; }
            if (/\d+px/.test(v)) found.push(`${page}: ${sel} { ${n}: ${v} } - eigene Pixel statt der Skala`);
          }
        }
      }
    }
    for (const sel of want) if (!reads.has(sel)) found.push(`${page}: ${sel} liest keinen Sektionsabstand der Skala`);
  }
  // Der Nach-oben-Knopf: ein Bauteil.
  for (const [page, html] of pages) {
    const body = stripComments(html);
    const links = body.match(/<a class="to-top"[^>]*id="toTop"/g) || [];
    if (links.length !== 1) found.push(`${page}: ${links.length}x <a class="to-top" id="toTop">`);
    // In einer Landmark (S11): nach </footer> stand er ausserhalb jeder, axe
    // meldete "region" auf allen fuenf Seiten. Er wohnt in der Fusszeile;
    // fixed haelt ihn trotzdem in der Ecke (die Fusszeile bildet keinen
    // Containing Block: kein transform, filter oder contain).
    const foot = (body.match(/<footer class="site-foot">[\s\S]*?<\/footer>/) || [''])[0];
    if (links.length === 1 && !/<a class="to-top"[^>]*id="toTop"/.test(foot)) found.push(`${page}: der Nach-oben-Knopf steht ausserhalb der Fusszeile (keine Landmark, axe "region")`);
    const scripts = (body.match(/<script\b(?![^>]*\bsrc=)[^>]*>[\s\S]*?<\/script>/gi) || []).join('\n');
    if (/toTop/.test(scripts)) found.push(`${page}: schaltet den Nach-oben-Knopf selbst (gehoert nach site.js)`);
  }
  if (!/getElementById\('toTop'\)/.test(siteJs)) found.push('site.js: schaltet den Nach-oben-Knopf nicht');
  // Seit S10 verborgen per visibility statt display (er blendet und federt
  // ein, und site.js misst seine Ecke) und nur, solange die Pille das Band
  // haelt: am Seitenende (html.pill-end, index.html) uebernimmt er.
  const phoneHide = [...eachRule(siteCss)].some((r) => r.at.some((a) => /max-width:\s*700px/.test(a))
    && /\.mobile-cta\)\s*\.to-top/.test(r.selector) && /display:\s*none|visibility:\s*hidden/.test(r.body));
  if (!phoneHide) found.push('site.css: am Telefon schwebt der Nach-oben-Knopf neben der Install-Pille (zwei Pillen)');
  return found;
}

test('docs: Sektionsabstaende aus der Skala, ein Nach-oben-Knopf, am Telefon eine Pille', () => {
  assert.deepEqual(rhythmFindings(PAGES.map((p) => [p, read(p)]), read('assets/site.css'), read('assets/site.js')), []);
});

test('der Rhythmus-Guard erkennt den Schaden, gegen den er gebaut ist', () => {
  const pages = PAGES.map((p) => [p, read(p)]);
  const css = read('assets/site.css');
  const js = read('assets/site.js');
  const hit = (list, re) => list.some((l) => re.test(l));
  const swap = (page, from, to) => pages.map(([p, h]) => [p, p === page ? h.replace(from, to) : h]);
  // Die alte Galerie mit festem Desktop-Wert.
  const fixed = swap('index.html', '.gallery { padding: var(--sec-s) 0; }', '.gallery { padding: 88px 0; }');
  assert.notDeepEqual(fixed, pages);
  assert.ok(hit(rhythmFindings(fixed, css, js), /index\.html: \.gallery \{ padding: 88px 0 \} - eigene Pixel/));
  // install.html mit der alten Telefon-Ueberschreibung.
  const phone = swap('install.html', '@media (max-width: 760px) {', '@media (max-width: 760px) {\n      section { padding: 56px 0; }');
  assert.notDeepEqual(phone, pages);
  assert.ok(hit(rhythmFindings(phone, css, js), /install\.html: section \{ padding: 56px 0 \}/));
  // Eine Stufe der Skala verliert ihr clamp().
  const flat = css.replace(/--sec-m: clamp\([^;]*\);/, '--sec-m: 96px;');
  assert.notEqual(flat, css);
  assert.ok(hit(rhythmFindings(pages, flat, js), /--sec-m fehlt oder fliesst nicht/));
  // Ein Seitenskript schaltet den Knopf wieder selbst.
  const own = swap('privacy.html', '<script src="assets/site.js" defer></script>',
    "<script>(function(){ var b = document.getElementById('toTop'); })();</script>\n<script src=\"assets/site.js\" defer></script>");
  assert.notDeepEqual(own, pages);
  assert.ok(hit(rhythmFindings(own, css, js), /privacy\.html: schaltet den Nach-oben-Knopf selbst/));
  // Der Knopf rutscht wieder hinter </footer>, ausserhalb jeder Landmark.
  const outside = swap('impressum.html', /(\s*<a class="to-top"[^\n]*<\/a>)\n<\/footer>/, '\n</footer>$1');
  assert.notDeepEqual(outside, pages);
  assert.ok(hit(rhythmFindings(outside, css, js), /impressum\.html: der Nach-oben-Knopf steht ausserhalb der Fusszeile/));
  // Zwei Pillen am Telefon.
  const two = css.replace(/html:not\(\.pill-end\) body:has\(\.mobile-cta\) \.to-top \{[^}]*\}/, '');
  assert.notEqual(two, css);
  assert.ok(hit(rhythmFindings(pages, two, js), /zwei Pillen/));
  // Eine Seite legt den Knopf wieder selbst an.
  const copy = swap('install.html', '</style>', '.to-top { position: fixed; right: 16px; }\n</style>');
  assert.deepEqual(sharedRuleCopies(copy), ['install.html: .to-top']);
});

// ── (20) Ankuenfte: nie im ersten Bildschirm, nie unter reduzierter Bewegung ──
//
// Bis S3 (Website-Kette 24.10.) startete JEDER .reveal-Kandidat bei opacity 0
// und wartete auf den Observer seiner Seite - auch der Kopf der
// Installationsanleitung im ersten Bildschirm. Dessen Absatz war das
// LCP-Element und malte 600-750ms nach dem ersten Bild (gemessen 728ms
// Desktop, 2.032ms am Telefon bei 4x CPU + Fast 4G). Seitdem gilt: `.reveal`
// ist nur ein Kandidat und sichtbar; versteckt wird allein `.rv`, und das
// setzt assets/site.js nur unterhalb des ersten Bildschirms und nie unter
// reduzierter Bewegung. Jede versteckende oder scroll-gebundene Regel steht
// in `prefers-reduced-motion: no-preference`.
const MOTION_PROPS = /^(opacity|translate|scale|transform|animation|animation-name|animation-timeline)$/;

function motionFindings(pages, siteCss, siteJs) {
  const found = [];
  const sheets = [['assets/site.css', siteCss], ...pages.flatMap(([p, h]) => inlineStyles(h).map((css) => [p, css]))];
  for (const [where, css] of sheets) {
    for (const r of eachRule(css)) {
      if (r.selector.startsWith('@') || r.at.some((a) => /\bprint\b/.test(a))) continue;
      const moving = declarations(r.body).filter(([n, v]) => MOTION_PROPS.test(n) && !/^(none|1|auto)(\s*!important)?$/.test(v));
      const gated = r.at.some((a) => /prefers-reduced-motion:\s*no-preference/.test(a));
      const sels = r.selector.split(',').map((s) => s.trim());
      if (sels.some((s) => /\.reveal\b/.test(s)) && moving.some(([n, v]) => n !== 'opacity' || /^0(\.0*)?$/.test(v))) {
        found.push(`${where}: ${r.selector} bewegt oder versteckt jeden Kandidaten (.reveal), auch im ersten Bildschirm`);
      }
      if (!gated && sels.some((s) => /\.rv\b/.test(s)) && moving.length) {
        found.push(`${where}: ${r.selector} bewegt eine Ankunft (.rv) ausserhalb von prefers-reduced-motion: no-preference`);
      }
      if (!gated && moving.some(([n]) => n === 'animation-timeline')) {
        found.push(`${where}: ${r.selector} bindet eine Animation an den Scroll ausserhalb von prefers-reduced-motion: no-preference`);
      }
      // S6: eine Ankunft spielt einmal. An einer view()-Zeitleiste lief sie
      // beim Hochscrollen rueckwaerts - was unten am Rand stand, blendete aus
      // und blieb in Ruhe halb durchsichtig (gemessen: eine .ho-row bei 841px
      // mit opacity 0, nachdem sie schon gelesen war).
      if (sels.some((s) => /\.rv\b/.test(s)) && moving.some(([n]) => n === 'animation-timeline')) {
        found.push(`${where}: ${r.selector} bindet eine Ankunft (.rv) an den Scroll - sie spielt beim Hochscrollen rueckwaerts`);
      }
    }
  }
  for (const [p, h] of pages) {
    const scripts = (stripComments(h).match(/<script\b(?![^>]*\bsrc=)[^>]*>[\s\S]*?<\/script>/gi) || []).join('\n');
    if (/querySelectorAll\(\s*['"]\.reveal['"]\s*\)/.test(scripts)) found.push(`${p}: schaltet die Ankuenfte selbst statt assets/site.js`);
  }
  const arm = siteJs.indexOf("classList.add('rv')");
  if (arm < 0) found.push('site.js: setzt keine Ankunft (.rv)');
  else {
    const before = siteJs.slice(0, arm);
    if (!/prefers-reduced-motion: reduce\)'\)\.matches\) return;/.test(before.slice(before.lastIndexOf('ARRIVALS')))) found.push('site.js: schaltet Ankuenfte auch unter reduzierter Bewegung scharf');
    if (!/top\s*>=\s*fold/.test(before) || !/fold\s*=\s*window\.innerHeight/.test(before)) found.push('site.js: schaltet Ankuenfte ohne Pruefung gegen den ersten Bildschirm scharf');
  }
  return found;
}

test('docs: keine Ankunft im ersten Bildschirm, reduzierte Bewegung schaltet alles ab', () => {
  assert.deepEqual(motionFindings(PAGES.map((p) => [p, read(p)]), read('assets/site.css'), read('assets/site.js')), []);
});

test('der Ankunfts-Guard erkennt den Schaden, gegen den er gebaut ist', () => {
  const pages = PAGES.map((p) => [p, read(p)]);
  const css = read('assets/site.css');
  const js = read('assets/site.js');
  const hit = (list, re) => list.some((l) => re.test(l));
  // Der alte Stand: jeder Kandidat startet unsichtbar, ganz oben im Blatt.
  const old = css + '\n.reveal { opacity: 0; transform: translateY(22px); transition: opacity .6s, transform .6s; }\n';
  assert.ok(hit(motionFindings(pages, old, js), /\.reveal bewegt oder versteckt jeden Kandidaten/));
  // Eine Ankunft ohne die Bewegungsbremse.
  const ungated = css + '\nhtml.js .rv:not(.vis) { opacity: 0; translate: 0 12px; }\n';
  assert.ok(hit(motionFindings(pages, ungated, js), /bewegt eine Ankunft \(\.rv\) ausserhalb/));
  // Ein Scroll-Effekt, der auch unter reduzierter Bewegung laeuft.
  const sda = pages.map(([p, h]) => [p, p === 'index.html' ? h.replace('</style>', '.hero-frame { animation: x linear both; animation-timeline: view(); }\n</style>') : h]);
  assert.ok(hit(motionFindings(sda, css, js), /index\.html: \.hero-frame bindet eine Animation an den Scroll/));
  // Der S3-Stand: Ankunft an der view()-Zeitleiste, auch gebremst ein Befund.
  const scrubbed = css + '\n@media (prefers-reduced-motion: no-preference) { html.js .rv { animation: rv-rise both; animation-timeline: view(); } }\n';
  assert.ok(hit(motionFindings(pages, scrubbed, js), /bindet eine Ankunft \(\.rv\) an den Scroll/));
  // Der alte Observer der Installationsseite.
  const own = pages.map(([p, h]) => [p, p === 'install.html' ? h.replace('</body>', "<script>document.querySelectorAll('.reveal').forEach(function(el){ obs.observe(el); });</script>\n</body>") : h]);
  assert.ok(hit(motionFindings(own, css, js), /install\.html: schaltet die Ankuenfte selbst/));
  // site.js ohne Bremse und ohne Falz.
  const always = js.replace("if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;", '');
  assert.notEqual(always, js);
  assert.ok(hit(motionFindings(pages, css, always), /auch unter reduzierter Bewegung/));
  const everywhere = js.replace(/top\s*>=\s*fold/g, 'top >= -Infinity');
  assert.notEqual(everywhere, js);
  assert.ok(hit(motionFindings(pages, css, everywhere), /ohne Pruefung gegen den ersten Bildschirm/));
});

/* ============================================================================
 * (21) Erster Bildschirm (S4, 2026-10-24).
 *
 * Die Signatur aus S3 (die Hero-Collage trennt sich beim Wegscrollen) hing an
 * einer view-timeline am .hero-visual - und stand trotzdem still: .hero trug
 * overflow:hidden, das macht ihn zum Scroll-Container, und view() bindet an
 * den NAECHSTEN Scroll-Container. Der scrollt nie, die Animation blieb bei
 * Fortschritt 0. Der Guard verlangt, dass jeder Vorfahr einer view-timeline,
 * der etwas abschneidet, das mit `clip` tut. Dazu der Haushalt im ersten
 * Bildschirm: die Zeile steht im Hero, nicht erst in der Familien-Sektion.
 * ========================================================================== */
const TIMELINE_ANCESTORS = { '.hero-visual': ['.hero'] };

function firstScreenFindings(html) {
  const found = [];
  const rules = inlineStyles(html).flatMap((css) => [...eachRule(css)])
    .filter((r) => !r.selector.startsWith('@') && !r.at.some((a) => /\bprint\b/.test(a)));
  for (const [subject, ancestors] of Object.entries(TIMELINE_ANCESTORS)) {
    if (!rules.some((r) => r.selector.split(',').map((s) => s.trim()).includes(subject)
      && declarations(r.body).some(([n]) => n === 'view-timeline'))) continue;
    for (const anc of ancestors) {
      for (const r of rules.filter((x) => x.selector.split(',').map((s) => s.trim()).includes(anc))) {
        const ov = declarations(r.body).filter(([n]) => /^overflow(-[xy])?$/.test(n)).map(([, v]) => v);
        if (ov.length && ov[ov.length - 1] !== 'clip' && /hidden|auto|scroll/.test(ov[ov.length - 1])) {
          found.push(`${anc} { overflow: ${ov[ov.length - 1]} } macht den Vorfahren von ${subject} zum Scroll-Container - die view-timeline steht still`);
        }
      }
    }
  }
  const hero = html.match(/<header class="hero"[\s\S]*?<\/header>/)?.[0] || '';
  if (!/data-t="hero_house"/.test(hero)) found.push('kein Haushaltssatz (hero_house) im Hero');
  for (const lang of ['en', 'de']) {
    const v = dictValue(dictBlock(html, lang), 'hero_house');
    if (!v || !/invite|Einladung/i.test(v)) found.push(`hero_house (${lang}) nennt den Einladungslink nicht`);
  }
  return found;
}

test('index.html: die Hero-Signatur kann scrollen, und der Haushalt steht im ersten Bildschirm', () => {
  assert.deepEqual(firstScreenFindings(read('index.html')), []);
});

test('der Erster-Bildschirm-Guard erkennt den Schaden, gegen den er gebaut ist', () => {
  const html = read('index.html');
  const s3 = html.replace('overflow: hidden; overflow: clip; }', 'overflow: hidden; }');
  assert.notEqual(s3, html, 'Vorbedingung: .hero mit hidden/clip');
  assert.deepEqual(firstScreenFindings(s3), ['.hero { overflow: hidden } macht den Vorfahren von .hero-visual zum Scroll-Container - die view-timeline steht still']);
  const noHouse = html.replace(/<p class="hero-house">[\s\S]*?<\/p>/, '');
  assert.notEqual(noHouse, html);
  assert.deepEqual(firstScreenFindings(noHouse), ['kein Haushaltssatz (hero_house) im Hero']);
});

// ── (22) Sprachzahlen der Website = Locale-Dateien ──────────────────────────
//
// Die README prueft ihre Sprachzahl gegen public/locales/ (test:readme-
// consistency), die Website nicht: mit zh-Hant (#2178) kam die 27. Sprache,
// und die Proof-Leiste der Startseite sagte weiter 26, der Web-Installer auf
// install.html ebenso (gemessen S6, 24.10.). Die App-Zahl ist die Zahl der
// Dateien in public/locales/, die des Installers die in
// tools/installer/locales/ (ohne den cli-Ordner).
function languageCountFindings(index, install) {
  const count = (dir) => readdirSync(resolve(ROOT, dir)).filter((f) => f.endsWith('.json')).length;
  const app = count('public/locales');
  const wizard = count('tools/installer/locales');
  const found = [];
  const proof = index.match(/<b>(\d+)<\/b> <span data-t="proof_langs">/);
  if (!proof) found.push('index.html: Sprachzahl der Proof-Leiste nicht gefunden - Muster veraltet?');
  else if (Number(proof[1]) !== app) found.push(`index.html: Proof-Leiste nennt ${proof[1]} Sprachen, public/locales/ hat ${app}`);
  const claims = [...install.matchAll(/(\d+) (?:languages|Sprachen)\b/g)].map((m) => Number(m[1]));
  if (claims.length < 3) found.push(`install.html: nur ${claims.length} Sprachangaben des Installers gefunden - Muster veraltet?`);
  for (const c of claims) if (c !== wizard) found.push(`install.html: der Installer nennt ${c} Sprachen, tools/installer/locales/ hat ${wizard}`);
  return found;
}

test('docs: die Sprachzahlen der Website sind die Zahl der Locale-Dateien', () => {
  assert.deepEqual(languageCountFindings(read('index.html'), read(INSTALL)), []);
});

test('der Sprachzahl-Guard erkennt den Schaden, gegen den er gebaut ist', () => {
  const index = read('index.html');
  const stale = index.replace(/<b>\d+<\/b> <span data-t="proof_langs">/, '<b>26</b> <span data-t="proof_langs">');
  assert.notEqual(stale, index);
  assert.match(languageCountFindings(stale, read(INSTALL)).join(), /Proof-Leiste nennt 26 Sprachen/);
  const install = read(INSTALL).replace(/\d+ Sprachen\b/, '3 Sprachen');
  assert.match(languageCountFindings(index, install).join(), /der Installer nennt 3 Sprachen/);
});

// ── (23) Retina-Stufe der grossen Aufnahmen: nur nach Breite, nie fuer DPR 1 ──

/**
 * Slotbreite in CSS-Pixeln, die ein sizes-Attribut bei Viewportbreite `vw`
 * ergibt, oder null, wenn ein Eintrag nicht auswertbar ist. Kennt genau die
 * Formen der Seite: (max-width|min-width: Npx) [and ...], Npx, Nvw,
 * calc(100vw - Npx).
 */
function slotWidth(sizes, vw) {
  for (const raw of sizes.split(/,(?![^(]*\))/).map((x) => x.trim())) {
    const m = raw.match(/^((?:\((?:max|min)-width:\s*\d+px\)\s*(?:and\s*)?)*)(.+)$/);
    if (!m) return null;
    const ok = [...m[1].matchAll(/\((max|min)-width:\s*(\d+)px\)/g)]
      .every(([, kind, n]) => (kind === 'max' ? vw <= Number(n) : vw >= Number(n)));
    if (!ok) continue;
    const len = m[2].trim();
    let v;
    if ((v = len.match(/^(\d+(?:\.\d+)?)px$/))) return Number(v[1]);
    if ((v = len.match(/^(\d+(?:\.\d+)?)vw$/))) return (vw * Number(v[1])) / 100;
    if ((v = len.match(/^calc\(100vw - (\d+)px\)$/))) return vw - Number(v[1]);
    return null;
  }
  return null;
}

/**
 * Die dritte Stufe (@2400.webp, S10) holt die Desktopaufnahme im grossen Slot
 * fuer Retina-Schirme ab. Sie darf nur ueber einen Breiten-Deskriptor
 * erreichbar sein, und kein Slot darf bei DPR 1 breiter werden als die
 * 1400er-Stufe - sonst laedt ein normaler Bildschirm die doppelte Datei.
 * Dazu muessen die Breiten der Seite (SHOT_W.webLead, Hero-Kopfskript) die
 * des Build-Skripts sein: eine Abweichung laesst den Browser nach einer Datei
 * waehlen, die eine andere Breite hat, als ihr Deskriptor behauptet.
 */
function retinaTierFindings(html, build) {
  const found = [];
  const b = build.match(/'web-lead':\s*\{\s*xl:\s*(\d+),\s*'2x':\s*(\d+),\s*'1x':\s*(\d+)\s*\}/);
  if (!b) return ['build-screenshot-webp.mjs: Profil web-lead nicht gefunden - Muster veraltet?'];
  const tiers = [b[3], b[2], b[1]].map(Number);
  const page = (html.match(/webLead:\s*\[(\d+),\s*(\d+),\s*(\d+)\]/) || []).slice(1).map(Number);
  if (page.join() !== tiers.join()) found.push(`SHOT_W.webLead (${page.join('/')}) weicht vom Build-Skript ab (${tiers.join('/')})`);
  const head = (heroHeadScript(html).match(/w = n \? \[[^\]]*\] : \[(\d+),\s*(\d+),\s*(\d+)\]/) || []).slice(1).map(Number);
  if (head.join() !== tiers.join()) found.push(`Hero-Kopfskript (${head.join('/')}) weicht vom Build-Skript ab (${tiers.join('/')})`);
  // Code und Markup (Pfad oder String-Literal), keine Kommentare.
  for (const m of html.matchAll(/(?<=['-]web|')@2400\.webp/g)) {
    const after = html.slice(m.index, m.index + 40);
    if (!/^@2400\.webp(?:'\) ?\+ ?' ' ?\+ ?w\[2\] ?\+ ?'w'| 2400w)/.test(after)) found.push(`@2400.webp ohne Breiten-Deskriptor: "${after}"`);
  }
  let leads = 0;
  for (const tag of html.matchAll(/<img\b[^>]*>/g)) {
    if (!/data-shot-profile="lead"/.test(tag[0]) || !/data-light="screenshots\/[^"]+-web\.png"/.test(tag[0])) continue;
    leads++;
    const sizes = (tag[0].match(/\bdata-sizes="([^"]+)"/) || [])[1];
    const name = (tag[0].match(/data-light="screenshots\/([^"]+)"/) || [])[1];
    if (!sizes) { found.push(`${name}: grosser Slot ohne data-sizes - der Browser nimmt 100vw an`); continue; }
    let max = 0;
    for (let vw = 320; vw <= 3840; vw++) {
      const w = slotWidth(sizes, vw);
      if (w === null) { found.push(`${name}: sizes nicht auswertbar ("${sizes}")`); max = -1; break; }
      max = Math.max(max, w);
    }
    if (max > tiers[1]) found.push(`${name}: Slot bis ${Math.round(max)}px - bei DPR 1 laedt das die ${tiers[2]}er-Stufe statt ${tiers[1]}`);
  }
  if (!leads) found.push('keine Desktopaufnahme im grossen Slot gefunden - Muster veraltet?');
  return found;
}

const BUILD_WEBP = () => readFileSync(resolve(ROOT, 'scripts/build-screenshot-webp.mjs'), 'utf8');

test('index.html: die 2400er-Stufe erreicht nur Retina-Schirme, nach Breite gewaehlt', () => {
  assert.deepEqual(retinaTierFindings(read('index.html'), BUILD_WEBP()), []);
});

test('der Retina-Stufen-Guard erkennt den Schaden, gegen den er gebaut ist', () => {
  const html = read('index.html');
  // Ohne sizes-Grenze (100vw) wuerde ein 1920er-Schirm bei DPR 1 die 2400er-Datei ziehen.
  const wide = html.replace('data-sizes="(max-width: 860px) 300px, (min-width: 1200px) 960px, 80vw"', 'data-sizes="100vw"');
  assert.notEqual(wide, html);
  assert.match(retinaTierFindings(wide, BUILD_WEBP()).join(), /bei DPR 1 laedt das die 2400er-Stufe/);
  // Dichte- statt Breiten-Deskriptor.
  const dense = html.replace("'@2400.webp') + ' ' + w[2] + 'w'", "'@2400.webp') + ' 2x'");
  assert.notEqual(dense, html);
  assert.match(retinaTierFindings(dense, BUILD_WEBP()).join(), /@2400\.webp ohne Breiten-Deskriptor/);
  // Breiten-Drift zwischen Build-Skript und Seite.
  const drift = BUILD_WEBP().replace("xl: 2400", "xl: 2300");
  assert.match(retinaTierFindings(html, drift).join(), /SHOT_W\.webLead .* weicht vom Build-Skript ab/);
  assert.equal(slotWidth('(max-width: 467px) calc(100vw - 50px), (max-width: 860px) 418px, 1150px', 400), 350);
});

// ── (24) Version und Datum auf der Website = package.json und CHANGELOG ─────
/**
 * Seit S1 (Website-Critique 2026-10-30) standen Version und Datum dreimal in
 * index.html (Proof-Zeile, "Gehoert euch", Fuss) und einmal in install.html,
 * alle von Hand gepflegt; release-prep greift die alte Nummer woertlich, das
 * Datum aber nur "als sichtbaren Text" - eine vergessene Stelle faellt dort
 * niemandem auf. Seit S2 steht die Nummer nur noch in "Gehoert euch" und im
 * Fuss, und dieser Guard koppelt jede Stelle an die Quelle: jede Version
 * (`<b>vX.Y.Z</b>`) ist die aus package.json, jedes `data-released` das Datum,
 * das der CHANGELOG fuer genau diese Version nennt, und der sichtbare Text
 * (Fallback ohne JS) sagt dasselbe Datum.
 */
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'];

function releaseFacts(pkg, changelog) {
  const version = JSON.parse(pkg).version;
  const m = changelog.match(new RegExp(String.raw`^## \[${version.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')}\] - (\d{4}-\d{2}-\d{2})`, 'm'));
  return { version, date: m ? m[1] : null };
}

function versionFindings(pages, facts) {
  const found = [];
  if (!facts.date) return [`CHANGELOG nennt kein Datum fuer ${facts.version}`];
  const [y, mo, d] = facts.date.split('-').map(Number);
  const visible = `${d} ${MONTH_NAMES[mo - 1]} ${y}`;
  for (const [page, html] of Object.entries(pages)) {
    const body = stripComments(html);
    const versions = [...body.matchAll(/<b>v(\d+\.\d+\.\d+)<\/b>/g)].map((m) => m[1]);
    const dates = [...body.matchAll(/data-released="([^"]*)"[^>]*>([^<]*)</g)].map((m) => [m[1], m[2].trim()]);
    if (!versions.length) found.push(`${page}: keine Versionsangabe gefunden - Muster veraltet?`);
    if (!dates.length) found.push(`${page}: kein data-released gefunden - Muster veraltet?`);
    for (const v of versions) if (v !== facts.version) found.push(`${page}: nennt v${v}, package.json ist ${facts.version}`);
    for (const [iso, text] of dates) {
      if (iso !== facts.date) found.push(`${page}: data-released="${iso}", der CHANGELOG datiert ${facts.version} auf ${facts.date}`);
      if (text !== visible) found.push(`${page}: sichtbares Datum "${text}" statt "${visible}"`);
    }
  }
  return found;
}

const SITE_RELEASE = () => releaseFacts(
  readFileSync(resolve(ROOT, 'package.json'), 'utf8'),
  readFileSync(resolve(ROOT, 'CHANGELOG.md'), 'utf8'));

test('docs: jede Version und jedes Release-Datum der Website folgen package.json und dem CHANGELOG', () => {
  assert.deepEqual(versionFindings({ 'index.html': read('index.html'), [INSTALL]: read(INSTALL) }, SITE_RELEASE()), []);
});

test('index.html: die Versionsnummer steht hoechstens zweimal (Lebenszeichen und Fuss)', () => {
  const n = (stripComments(read('index.html')).match(/<b>v\d+\.\d+\.\d+<\/b>/g) || []).length;
  assert.ok(n <= 2, `${n} Versionsangaben in index.html - jede weitere ist eine Stelle, die beim Release vergessen wird`);
});

test('der Versions-Guard erkennt den Schaden, gegen den er gebaut ist', () => {
  const facts = SITE_RELEASE();
  const html = read('index.html');
  // Eine Stelle bleibt beim Release auf der alten Nummer stehen.
  const stale = html.replace(`<b>v${facts.version}</b>`, '<b>v2.82.0</b>');
  assert.notEqual(stale, html);
  assert.match(versionFindings({ 'index.html': stale }, facts).join(), /nennt v2\.82\.0/);
  // Das Attribut zieht mit, der sichtbare Text nicht (der Fall, den release-prep nur per Hand prueft).
  const [y, mo, d] = facts.date.split('-').map(Number);
  const text = html.replace(`>${d} ${MONTH_NAMES[mo - 1]} ${y}<`, '>1 January 2020<');
  assert.notEqual(text, html);
  assert.match(versionFindings({ 'index.html': text }, facts).join(), /sichtbares Datum "1 January 2020"/);
  // Das Attribut bleibt stehen.
  const attr = html.replace(`data-released="${facts.date}"`, 'data-released="2020-01-01"');
  assert.match(versionFindings({ 'index.html': attr }, facts).join(), /data-released="2020-01-01"/);
  // Eine Version ohne CHANGELOG-Eintrag.
  assert.deepEqual(versionFindings({}, releaseFacts('{"version":"9.9.9"}', '## [1.0.0] - 2020-01-01')), ['CHANGELOG nennt kein Datum fuer 9.9.9']);
});

// ── (25) Outbound: was der Betreiber einschaltet, steht auch auf der Seite ───
/**
 * Der Outbound-Guard (3) haelt nur die Liste "Once you switch them on" der
 * README. Zwei Verbindungen schaltet der BETREIBER ein, und die Seite
 * verschwieg beide (Website-Critique 2026-10-30, handoff-2 P2): das Profilbild
 * von Gravatar (schickt einen Hash der E-Mail-Adresse) und die Installation
 * von Erweiterungsmodulen von GitHub (MODULES_ALLOW_WEB_INSTALL). Beide haengen
 * an je einem Dienst im Code; gibt es den Dienst, muss tb_out_list ihn nennen.
 */
const OPERATOR_OUTBOUND = [
  { file: 'server/services/gravatar.js', says: { en: /Gravatar/, de: /Gravatar/ } },
  { file: 'server/services/module-github.js', says: { en: /modules from GitHub/, de: /Erweiterungsmodule von GitHub/ } },
];

function operatorOutboundFindings(html, has = (p) => existsSync(resolve(ROOT, p))) {
  const found = [];
  for (const lang of ['en', 'de']) {
    const list = dictValue(dictBlock(html, lang), 'tb_out_list');
    const text = list === null ? '' : stripTags(unescapeJs(list));
    for (const c of OPERATOR_OUTBOUND) {
      if (has(c.file) && !c.says[lang].test(text)) found.push(`tb_out_list (${lang}) verschweigt ${c.file} (${c.says[lang]})`);
    }
  }
  return found;
}

test('index.html: die Outbound-Liste nennt auch, was der Betreiber einschaltet', () => {
  assert.deepEqual(operatorOutboundFindings(read('index.html')), []);
});

test('der Betreiber-Outbound-Guard erkennt den Schaden, gegen den er gebaut ist', () => {
  // Der Stand vor S2, woertlich: ohne Gravatar und ohne Modulinstallation.
  const before = read('index.html').replace(/(tb_out_list:')[^']*'/g,
    "$1Opening the calendar settings loads the list of holiday countries from openholidaysapi.org, and weather connect once you switch them on.'");
  const found = operatorOutboundFindings(before);
  assert.equal(found.length, 4, found.join('\n'));
  // Gibt es den Dienst nicht mehr, verlangt der Guard ihn auch nicht.
  assert.deepEqual(operatorOutboundFindings(before, () => false), []);
});

// ── (26) CardDAV ist nur Lesen: kein Satz verspricht Kontakte in beide Richtungen ──
/**
 * Der Kontakte-Abgleich holt nur herein (docs/SPEC.md "CardDAV multi-account
 * sync: ... read-only inbound sync", server/services/cardav-sync.js schreibt
 * nichts zurueck). Die Startseite sagte trotzdem "Calendars and contacts sync
 * both ways over CalDAV and CardDAV", install.html "Two-way sync with ...
 * CalDAV/CardDAV" - und widersprach damit der eigenen FAQ (long_a7, Website-
 * Critique 2026-10-30, handoff-2 P1). Ein Satz, der CardDAV und "beide
 * Richtungen" nennt, muss deshalb sagen, dass Kontakte nur hereinkommen.
 */
const TWO_WAY = /both ways|two-way|beide Richtungen|Zwei-Wege/i;
const INBOUND_ONLY = /come in|read in|fetches|holt|herein|nur lesend/i;

function carddavTwoWayFindings(pages) {
  const found = [];
  for (const [page, html] of Object.entries(pages)) {
    for (const lang of ['en', 'de']) {
      for (const [key, text] of dictEntries(dictBlock(html, lang) || '')) {
        for (const sentence of text.split(/(?<=\.)\s+/)) {
          if (/CardDAV/.test(sentence) && TWO_WAY.test(sentence) && !INBOUND_ONLY.test(sentence)) {
            found.push(`${page} ${key} (${lang}): "${sentence.slice(0, 90)}..." verspricht CardDAV in beide Richtungen`);
          }
        }
      }
    }
  }
  return found;
}

test('docs: kein Satz verspricht den Kontakte-Abgleich in beide Richtungen', () => {
  assert.ok(existsSync(resolve(ROOT, 'server/services/cardav-sync.js')), 'Vorbedingung: der CardDAV-Abgleich liegt dort');
  assert.match(readFileSync(resolve(ROOT, 'docs/SPEC.md'), 'utf8'), /read-only inbound sync/, 'SPEC sagt nicht mehr "read-only inbound" - Guard pruefen');
  assert.deepEqual(carddavTwoWayFindings({ 'index.html': read('index.html'), [INSTALL]: read(INSTALL) }), []);
});

test('der CardDAV-Guard erkennt den Schaden, gegen den er gebaut ist', () => {
  // Die Saetze vor S2, woertlich.
  const old = {
    'index.html': "  var T = {\n    en: {\n      more_scope:'Calendars and contacts sync both ways over CalDAV and CardDAV, documents can live on WebDAV.'\n    },\n    de: {\n      more_scope:'Kalender und Kontakte synchronisieren in beide Richtungen über CalDAV und CardDAV.'\n    }\n  };",
  };
  assert.equal(carddavTwoWayFindings(old).length, 2, carddavTwoWayFindings(old).join('\n'));
  const install = read(INSTALL).replace('multi-account CalDAV (iCloud, Nextcloud, Radicale), contacts read in over CardDAV,', 'multi-account CalDAV/CardDAV (iCloud, Nextcloud, Radicale),');
  assert.notEqual(install, read(INSTALL));
  assert.match(carddavTwoWayFindings({ [INSTALL]: install }).join(), /pt_cal_desc \(en\)/);
});

// ── (27) Ausschnitte der Verbindungen (S3, Website-Critique 2026-10-30) ─────
//
// "Alles greift ineinander" zeigt je Verbindung zwei Ausschnitte aus
// Telefonaufnahmen, gebaut von scripts/build-screenshot-crops.mjs nach
// docs/screenshots[/<locale>]/crops/. Sie laufen nicht durch die Aufnahme-
// Pipeline der Seite (data-light/PNG-Rueckfall), also haelt sie hier ein
// eigener Guard: jeder Ausschnitt, den die Seite nennt, steht in der Tabelle
// des Build-Skripts (sonst baut ihn nach dem naechsten Screenshot-Lauf
// niemand neu und er zeigt still den alten Stand), und es gibt ihn in jedem
// Sprachordner in beiden Themes und beiden Breiten - ein fehlender faellt im
// Browser auf den englischen zurueck, der Fehler bliebe unsichtbar. Das
// Markup traegt die englische helle Fassung mit Breiten-Deskriptoren.
function cropFindings(html, build, exists) {
  const found = [];
  const table = new Set([...build.matchAll(/\{\s*name:\s*'([a-z0-9-]+)',\s*from:/g)].map((m) => m[1]));
  const tags = [...maskNonMarkup(html).matchAll(/<img\b[^>]*\bdata-crop="([^"]+)"[^>]*>/g)];
  if (!tags.length) return ['keine Ausschnitte (data-crop) auf der Seite - Muster veraltet?'];
  for (const [tag, name] of tags) {
    if (!table.has(name)) found.push(`${name}: steht nicht in CROPS (scripts/build-screenshot-crops.mjs)`);
    const b = `screenshots/crops/${name}-light`;
    if (!tag.includes(`src="${b}.webp"`) || !tag.includes(`srcset="${b}@1x.webp 320w, ${b}.webp 640w, ${b}@3x.webp 960w"`)) found.push(`${name}: src/srcset nicht die englische helle Fassung mit 320w/640w/960w`);
    if (!/\bloading="lazy"/.test(tag)) found.push(`${name}: nicht lazy - mit src im Markup holte der Browser die englische helle Fassung vor dem Tausch`);
    for (const dir of localeDirs()) {
      for (const theme of ['light', 'dark']) {
        for (const suffix of ['.webp', '@1x.webp', '@3x.webp']) {
          const rel = `${dir ? `${dir}/` : ''}crops/${name}-${theme}${suffix}`;
          if (!exists(rel)) found.push(`screenshots/${rel} fehlt`);
        }
      }
    }
  }
  return found;
}

const CROPS_BUILD = () => readFileSync(resolve(ROOT, 'scripts/build-screenshot-crops.mjs'), 'utf8');

test('index.html: jeder Ausschnitt der Verbindungen ist gebaut, in jeder Sprache und jedem Theme', () => {
  assert.deepEqual(cropFindings(read('index.html'), CROPS_BUILD(), (rel) => existsSync(resolve(SHOTS, rel))), []);
});

test('der Ausschnitt-Guard erkennt den Schaden, gegen den er gebaut ist', () => {
  const html = read('index.html');
  const build = CROPS_BUILD();
  const all = () => true;
  // Eine Datei fehlt im deutschen Ordner.
  assert.match(cropFindings(html, build, (rel) => rel !== 'de/crops/handoff-budget-dark@1x.webp').join(), /de\/crops\/handoff-budget-dark@1x\.webp fehlt/);
  // Der Ausschnitt steht nicht mehr in der Tabelle des Build-Skripts.
  const gone = build.replace("{ name: 'handoff-pantry',", "{ name: 'handoff-larder',");
  assert.notEqual(gone, build);
  assert.match(cropFindings(html, gone, all).join(), /handoff-pantry: steht nicht in CROPS/);
  // Ohne lazy.
  const eager = html.replace(/(data-crop="handoff-meals"[^>]*?) loading="lazy"/, '$1');
  assert.notEqual(eager, html);
  assert.match(cropFindings(eager, build, all).join(), /handoff-meals: nicht lazy/);
  // Der Stand vor S7: zwei Stufen - am Telefon mit DPR 3 weich (0,79).
  assert.match(cropFindings(html, build, (rel) => !rel.endsWith('@3x.webp')).join(), /handoff-meals-light@3x\.webp fehlt/);
  const two = html.replace(', screenshots/crops/handoff-meals-light@3x.webp 960w', '');
  assert.notEqual(two, html);
  assert.match(cropFindings(two, build, all).join(), /handoff-meals: src\/srcset nicht die englische helle Fassung mit 320w\/640w\/960w/);
  // Der Stand vor S3: keine Ausschnitte.
  assert.deepEqual(cropFindings(read('index.html').replace(/data-crop=/g, 'data-x='), build, all), ['keine Ausschnitte (data-crop) auf der Seite - Muster veraltet?']);
});

// ── (28) Bedienelemente, Bewegung, Messbefunde (S4, Critique 2026-10-30) ─────
/**
 * Die Stimme bleibt selten. Bis S4 trug JEDER Sektionskopf ein kursiv-
 * violettes <em> (achtmal auf der Seite), und die Betonung las sich als
 * Schriftart, nicht als Betonung. Erlaubt sind die h1 (hero_h1_em) und der
 * Schluss (cta_title) - im Markup wie in beiden Woerterbuechern.
 */
const EM_ALLOWED = ['hero_h1_em', 'cta_title'];

/* Schneidet wiederholt, bis nichts mehr passt: ein einmaliger Durchlauf
 * liesse verschachtelte Reste wie "<scr<script></script>ipt>" stehen. */
function stripUntilStable(text, re) {
  let prev;
  do { prev = text; text = text.replace(re, ''); } while (text !== prev);
  return text;
}

function headlineEmFindings(html) {
  const found = [];
  const body = stripUntilStable(stripComments(html), /<style\b[\s\S]*?<\/style[^>]*>/gi);
  const markup = stripUntilStable(body, /<script\b[\s\S]*?<\/script[^>]*>/gi);
  for (const m of markup.matchAll(/<em\b[^>]*>/g)) {
    const own = (m[0].match(/data-t="([^"]+)"/) || [])[1];
    const host = (markup.slice(Math.max(0, m.index - 300), m.index).match(/data-t="([^"]+)"[^<]*$/) || [])[1];
    const key = own || host || '?';
    if (!EM_ALLOWED.includes(key)) found.push(`Markup: <em> in ${key}`);
  }
  for (const lang of ['en', 'de']) {
    const block = dictBlock(html, lang);
    for (const m of block.matchAll(/(\w+):\s*(['"])((?:\\.|(?!\2).)*)\2/g)) {
      if (/<em>/.test(m[3]) && !EM_ALLOWED.includes(m[1])) found.push(`T.${lang}.${m[1]}: <em>`);
    }
  }
  return found;
}

test('index.html: kursiv-violett betont nur die h1 und den Schluss', () => {
  assert.deepEqual(headlineEmFindings(read('index.html')), []);
});

test('der Betonungs-Guard erkennt den Schaden, gegen den er gebaut ist', () => {
  const html = read('index.html');
  const old = html.replace("ho_title:'Everything in it works together.'", "ho_title:'Everything in it <em>works together.</em>'")
    .replace('data-t="ho_title">Everything in it works together.</h2>', 'data-t="ho_title">Everything in it <em>works together.</em></h2>');
  assert.notEqual(old, html);
  assert.deepEqual(headlineEmFindings(old), ['Markup: <em> in ho_title', 'T.en.ho_title: <em>']);
  // Die erlaubten zwei bleiben still.
  assert.ok(/<em data-t="hero_h1_em">/.test(html) && /cta_title:'[^']*<em>/.test(html), 'Vorbedingung: h1 und Schluss tragen ihr <em>');
});

/**
 * Das LCP-Bild wird auf JEDER Breite vorgeladen. Bis S4 nur am breiten
 * Schirm (`if (!n)`): am Telefon war damals der Text das LCP-Element. Seit S3
 * ist es dort die Uebersicht im Telefonrahmen, und ohne Preload wartete sie
 * auf das Inline-Skript am Bild - Slow 4G, CPU 4x: 2.895 ms, davon 1.712 ms
 * Ladeverzoegerung; mit Preload 2.395 ms / 627 ms (gleiche Laufart).
 */
function heroPreloadEverywhereFindings(html) {
  const head = heroHeadScript(html);
  if (!/rel = 'preload'/.test(head)) return ['kein Preload im Kopfskript'];
  const before = head.slice(0, head.indexOf("rel = 'preload'"));
  const open = (before.match(/\{/g) || []).length - (before.match(/\}/g) || []).length;
  // Das Kopfskript steht in function + try: zwei offene Bloecke. Jeder weitere ist eine Bedingung.
  return open > 2 ? ['der Hero-Preload steht in einer Bedingung (nur eine Breite?) - am Telefon ist die Aufnahme das LCP-Element'] : [];
}

test('index.html: das Hero-Bild wird auf jeder Breite vorgeladen', () => {
  assert.deepEqual(heroPreloadEverywhereFindings(read('index.html')), []);
});

test('der Preload-Breiten-Guard erkennt den Schaden, gegen den er gebaut ist', () => {
  const html = read('index.html');
  const narrowOnly = html.replace("        k.rel = 'preload'; k.as = 'image';", "        if (!n) {\n        k.rel = 'preload'; k.as = 'image';")
    .replace("        document.head.appendChild(k);\n", "        document.head.appendChild(k);\n        }\n");
  assert.notEqual(narrowOnly, html);
  assert.equal(heroPreloadEverywhereFindings(narrowOnly).length, 1);
});

/**
 * Die Leiste: Sprung, Sprache und Theme sind EINE Glasgruppe (.nav-group),
 * Sprache ein Segment aus zwei Elementen (seit S7, langSegmentFindings im
 * Rahmen-Guard; bis dahin ein Knopf mit data-cur als ::before), Theme mit
 * sichtbarem Zustand (.nav-theme-label), GitHub auf jeder Breite nur Symbol.
 * Auf allen Seiten, die den Knopf tragen.
 */
function barGroupFindings(pages, siteCss) {
  const found = [];
  for (const [page, html] of pages) {
    const head = (stripComments(html).match(/<header class="site-bar">[\s\S]*?<\/header>/) || [''])[0];
    const group = (head.match(/<div class="nav-group">([\s\S]*?)\n\s*<\/div>/) || [])[1];
    if (!group) { found.push(`${page}: keine .nav-group in der Leiste`); continue; }
    if (!/id="themeBtn"/.test(group)) found.push(`${page}: Theme-Knopf ausserhalb der Gruppe`);
    if (/id="langSeg"/.test(head) && !/id="langSeg"/.test(group)) found.push(`${page}: Sprachsegment ausserhalb der Gruppe`);
    if (/id="navJump"/.test(head) && !/id="navJump"/.test(group)) found.push(`${page}: Sprungmenue ausserhalb der Gruppe`);
    if (/nav-gh|nav-install/.test(group)) found.push(`${page}: GitHub oder Installieren in der Gruppe`);
    if (/id="langBtn"/.test(head)) found.push(`${page}: der alte Sprach-Umschalter (#langBtn) steht wieder in der Leiste`);
    if (!/<span class="nav-theme-label">/.test(group)) found.push(`${page}: Theme ohne sichtbaren Zustand (.nav-theme-label)`);
  }
  const top = [...eachRule(siteCss)].find((r) => r.selector === '.nav-gh-label' && !r.at.length);
  if (!top || !/clip-path:\s*inset\(50%\)/.test(top.body)) found.push('site.css: .nav-gh-label nicht auf jeder Breite nur fuer Screenreader');
  return found;
}

test('docs: Sprung, Sprache und Theme sind eine Glasgruppe, GitHub ein Symbol', () => {
  assert.deepEqual(barGroupFindings(PAGES.map((p) => [p, read(p)]), read('assets/site.css')), []);
});

test('der Glasgruppen-Guard erkennt den Schaden, gegen den er gebaut ist', () => {
  const pages = PAGES.map((p) => [p, read(p)]);
  const css = read('assets/site.css');
  const flat = pages.map(([p, h]) => [p, p === 'install.html' ? h.replace('<div class="nav-group">\n', '').replace(/(<button class="nav-btn nav-theme"[\s\S]*?<\/button>)\n\s*<\/div>\n/, '$1\n') : h]);
  assert.notDeepEqual(flat, pages);
  assert.deepEqual(barGroupFindings(flat, css), ['install.html: keine .nav-group in der Leiste']);
  const oldSeg = pages.map(([p, h]) => [p, p === 'datenschutz.html' ? h.replace('<div class="nav-lang" id="langSeg"', '<div class="nav-lang" id="langBtn"') : h]);
  assert.notDeepEqual(oldSeg, pages);
  assert.deepEqual(barGroupFindings(oldSeg, css), ['datenschutz.html: der alte Sprach-Umschalter (#langBtn) steht wieder in der Leiste']);
  const ghWord = css.replace('\n.nav-gh-label { position: absolute;', '\n@media (max-width: 700px) {\n.nav-gh-label { position: absolute;').replace('white-space: nowrap; }\n/* Phones.', 'white-space: nowrap; }\n}\n/* Phones.');
  assert.notEqual(ghWord, css);
  assert.deepEqual(barGroupFindings(pages, ghWord), ['site.css: .nav-gh-label nicht auf jeder Breite nur fuer Screenreader']);
});

/**
 * Schwebende Pillen. Die Install-Pille weicht auch der Sektion Einrichten
 * (#install) - von dort bis zum Ende ist lueckenlos ein Besitzer im Bild;
 * auf Deutsch blieb sie vorher am Seitenende stehen (B, 98 %). "Nach oben"
 * kommt erst nach der halben Seite (site.js), am Telefon erst mit der
 * Fusszeile (html.pill-end), deren Band frei ist.
 *
 * Seit S7 (Re-Critique 2026-10-30) geht sie beim Runterscrollen weg und kommt
 * beim Hochscrollen wieder (html.pill-away nach der Scrollrichtung, mit
 * Schwelle); vorher stand sie beim Lesen ueber Ueberschriften und Fragen.
 * Unter reduzierter Bewegung blendet sie nur, ohne zu gleiten.
 */
function floatingPillFindings(html, siteJs) {
  const found = [];
  const body = stripComments(html);
  if (!/classList\.toggle\('pill-away', d > 0\)/.test(body)) found.push('Install-Pille: kein html.pill-away nach der Scrollrichtung - sie steht beim Lesen ueber dem Text');
  else if (!/Math\.abs\(d\) < \d+\) return/.test(body)) found.push('Install-Pille: Scrollrichtung ohne Schwelle - jedes Zittern laesst sie blinken');
  const rules = inlineStyles(html).flatMap((css) => [...eachRule(css)]);
  const away = rules.filter((r) => /html\.js\.pill-away \.mobile-cta\.show/.test(r.selector));
  if (!away.some((r) => r.at.some((a) => /max-width:\s*700px/.test(a)) && /visibility:\s*hidden/.test(r.body) && /opacity:\s*0/.test(r.body))) found.push('Install-Pille: html.pill-away blendet sie am Telefon nicht aus');
  if (!away.some((r) => r.at.some((a) => /prefers-reduced-motion:\s*reduce/.test(a)) && /transform:\s*translateX\(-50%\)\s*;?\s*$/.test(r.body.trim()))) found.push('Install-Pille: gleitet auch unter reduzierter Bewegung');
  const owners = (body.match(/var owners = \[([^\]]*)\]/) || [])[1] || '';
  if (!/getElementById\('install'\)/.test(owners)) found.push('Install-Pille: #install ist kein Besitzer - sie schwebt ueber dem eigenen Ziel');
  const end = (body.match(/classList\.toggle\('pill-end',[^\n]*/) || [''])[0];
  if (/ctaBox/.test(end)) found.push('pill-end schon mit der Schlusskarte - "Nach oben" laege dort auf Text');
  if (!/scrollHeight \* 0\.5/.test(siteJs)) found.push('site.js: "Nach oben" kommt nicht erst nach der halben Seite');
  return found;
}

test('index.html: die schwebenden Pillen weichen dem Einrichten und kommen spaet', () => {
  assert.deepEqual(floatingPillFindings(read('index.html'), read('assets/site.js')), []);
});

test('der Pillen-Guard erkennt den Schaden, gegen den er gebaut ist', () => {
  const html = read('index.html');
  const js = read('assets/site.js');
  const old = html.replace(", document.getElementById('install'), ctaBox, foot]", ', ctaBox, foot]')
    .replace("toggle('pill-end', inView.indexOf(foot) >= 0)", "toggle('pill-end', inView.indexOf(ctaBox) >= 0 || inView.indexOf(foot) >= 0)");
  assert.notEqual(old, html);
  assert.equal(floatingPillFindings(old, js).length, 2);
  const early = js.replace('document.documentElement.scrollHeight * 0.5', 'innerHeight');
  assert.notEqual(early, js);
  assert.deepEqual(floatingPillFindings(html, early), ['site.js: "Nach oben" kommt nicht erst nach der halben Seite']);
  // S7: ohne Richtung (der Stand bis S6), ohne Schwelle, und gleitend unter reduzierter Bewegung.
  const still = html.replace("root.classList.toggle('pill-away', d > 0);", '');
  assert.notEqual(still, html);
  assert.deepEqual(floatingPillFindings(still, js), ['Install-Pille: kein html.pill-away nach der Scrollrichtung - sie steht beim Lesen ueber dem Text']);
  const jitter = html.replace('if (Math.abs(d) < 12) return;', '');
  assert.notEqual(jitter, html);
  assert.deepEqual(floatingPillFindings(jitter, js), ['Install-Pille: Scrollrichtung ohne Schwelle - jedes Zittern laesst sie blinken']);
  const slide = html.replace('      html.js.pill-away .mobile-cta.show, html.js.cta-yield .mobile-cta.show { transform: translateX(-50%); }\n', '');
  assert.notEqual(slide, html);
  assert.deepEqual(floatingPillFindings(slide, js), ['Install-Pille: gleitet auch unter reduzierter Bewegung']);
});

/**
 * Katalog und Familie. Das Modulsymbol steht IN der h4, nicht als Kachel
 * davor (Detektor icon-tile-stack, 17x bis S4); und die Familie hat ein
 * eigenes Bild, seit die Wand in den Hero zog (S3) war sie Text.
 */
function catalogFamilyFindings(html) {
  const found = [];
  const body = stripComments(html);
  const tiles = (body.match(/<div class="mod-ico">/g) || []).length;
  if (tiles) found.push(`${tiles}x .mod-ico als eigene Kachel vor der Ueberschrift`);
  const cards = (body.match(/<h4><span class="mod-ico">/g) || []).length;
  if (!cards) found.push('kein Modul traegt sein Symbol in der h4');
  const fam = (body.match(/<section class="family" id="family">[\s\S]*?<\/section>/) || [''])[0];
  if (!/<img class="sc"[^>]*data-light="screenshots\//.test(fam)) found.push('#family ohne eigene Aufnahme');
  // Der Titel verspricht die Kuechenwand (S7): die volle Wandaufnahme steht
  // hier, nicht nur als Ausschnitt im Hero.
  else if (!/<img class="sc"[^>]*data-light="screenshots\/dashboard-wall-light-web\.png"/.test(fam)) found.push('#family zeigt die Kuechenwand nicht, die ihr Titel verspricht');
  return found;
}

test('index.html: Modulsymbol in der Ueberschrift, die Familie mit eigenem Bild', () => {
  assert.deepEqual(catalogFamilyFindings(read('index.html')), []);
});

test('der Katalog-und-Familie-Guard erkennt den Schaden, gegen den er gebaut ist', () => {
  const html = read('index.html');
  const tile = html.replace('<h4><span class="mod-ico">', '<div class="mod-ico"></div><h4><span class="x">');
  assert.notEqual(tile, html);
  assert.deepEqual(catalogFamilyFindings(tile), ['1x .mod-ico als eigene Kachel vor der Ueberschrift']);
  const bare = html.replace(/<figure class="fam-stage[\s\S]*?<\/figure>/, '');
  assert.notEqual(bare, html);
  assert.deepEqual(catalogFamilyFindings(bare), ['#family ohne eigene Aufnahme']);
  // Der Stand bis S6: nur die Pinnwand am Handy.
  const notesOnly = html.replace(/<span class="fam-wall">[\s\S]*?<\/noscript><\/span>/, '');
  assert.notEqual(notesOnly, html);
  assert.deepEqual(catalogFamilyFindings(notesOnly), ['#family zeigt die Kuechenwand nicht, die ihr Titel verspricht']);
});
