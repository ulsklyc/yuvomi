/**
 * Modul: allowScripts-Pins gegen den Lockfile
 * Zweck: `allowScripts` in package.json entscheidet ueber jedes Paket, das bei
 *        der Installation eigene Skripte mitbringt: erlaubt mit EXAKTER
 *        Version (`puppeteer@25.9.0`) - die Erlaubnis gilt der geprueften
 *        Fassung, nicht dem Namen - oder abgelehnt (`false`). esbuild und
 *        fsevents sind abgelehnt (#2686): das Programm von esbuild liegt in
 *        `@esbuild/<plattform>`, das Skript kopiert es nur an einen zweiten
 *        Ort (wer mit `--omit=optional` installiert, dem fehlt es fuer den
 *        Build), und fsevents bringt sein Binaerformat fertig mit.
 *
 *        DAS PROBLEM, GEGEN DAS DIESER TEST STEHT: Dependabot hebt die
 *        Abhaengigkeit und den Lockfile an, aber `allowScripts` fasst es nie
 *        an - es kennt das Feld nicht. Nach jedem Bump zeigt der Pin damit auf
 *        eine Version, die gar nicht mehr installiert wird. Das bricht nichts
 *        sichtbar (der Chrome-Download laeuft weiter), und genau deshalb faellt
 *        es niemandem auf: eine Erlaubnis, die ins Leere zeigt, sieht aus wie
 *        eine, die gilt.
 *
 *        Gemessen am 2026-09-01 nach dem Merge von #968: puppeteer stand im
 *        Lock auf 25.9.0 und im Pin auf 25.8.0.
 *
 * Ausfuehren: npm run test:allow-scripts-pins
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf-8'));
const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf-8'));

/**
 * `puppeteer@25.9.0` -> { name: 'puppeteer', version: '25.9.0' }, auch fuer @scope/name;
 * `esbuild` (nur der Name) -> version null.
 * @param {string} pin
 */
function splitPin(pin) {
  const at = pin.lastIndexOf('@');
  return at > 0 ? { name: pin.slice(0, at), version: pin.slice(at + 1) } : { name: pin, version: null };
}

/**
 * Jede installierte Fassung, auch verschachtelt unter einem anderen Paket.
 * @type {{ name: string, version: string, scripts: boolean }[]}
 */
const installed = Object.entries(lock.packages).filter(([path]) => path !== '').map(([path, entry]) => ({
  name: entry.name ?? path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length),
  version: entry.version,
  scripts: entry.hasInstallScript === true,
}));

/** @type {[string, boolean][]} */
const pins = Object.entries(pkg.allowScripts || {});

test('jeder allowScripts-Pin nennt die Version, die auch installiert wird', () => {
  assert.ok(pins.length > 0, 'ohne Pins hat dieser Test nichts zu pruefen');

  const drift = [];
  for (const [pin] of pins) {
    const { name, version } = splitPin(pin);
    if (version === null) continue;
    const found = installed.filter((p) => p.name === name).map((p) => p.version);
    if (!found.includes(version)) drift.push(`${name}: Pin ${version}, Lock ${found.join(', ') || 'fehlt'}`);
  }

  assert.deepEqual(drift, [],
    'diese allowScripts-Pins zeigen auf eine Version, die nicht installiert wird. '
    + 'Nach einem Dependabot-Bump ist das der Normalfall - das Feld wird nicht mitgezogen. '
    + `Pin in package.json nachziehen: ${drift.join(' | ')}`);
});

test('eine Erlaubnis nennt eine Version, eine Ablehnung darf den Namen allein nennen', () => {
  // Eine Erlaubnis ohne Version gaelte auch fuer eine Fassung, die niemand gelesen hat. Eine
  // Ablehnung ohne Version gilt fuer jede kommende mit und muss keinem Bump folgen.
  const open = pins.filter(([pin, allowed]) => allowed !== false && splitPin(pin).version === null).map(([pin]) => pin);
  assert.deepEqual(open, [], `allowScripts erlaubt ohne Version: ${open.join(', ')}`);
});

test('jedes Paket mit Installationsskript ist erlaubt oder abgelehnt (#2686)', () => {
  // npm nennt ein Paket ohne Eintrag nur in einer Warnung; ob dessen Skript laeuft, haengt
  // dann an der npm-Fassung und nicht an einer Entscheidung.
  const listed = new Set(pins.map(([pin]) => pin));
  const undecided = installed.filter((p) => p.scripts && !listed.has(p.name) && !listed.has(`${p.name}@${p.version}`))
    .map((p) => `${p.name}@${p.version}`);
  assert.deepEqual(undecided, [], `ohne Eintrag in allowScripts: ${undecided.join(', ')}`);
});

test('jedes genannte Paket ist installiert und bringt ein Installationsskript mit', () => {
  // Ein Eintrag fuer ein Paket, das es nicht mehr gibt, ist kein Fehler mit Wirkung,
  // aber eine Erlaubnis ohne Empfaenger - und beim Lesen der Liste eine falsche
  // Auskunft darueber, was hier Skripte ausfuehren darf.
  const verwaist = pins.map(([pin]) => splitPin(pin).name)
    .filter((name) => !installed.some((p) => p.name === name && p.scripts));

  assert.deepEqual(verwaist, [], `allowScripts nennt Pakete ohne Installationsskript im Lock: ${verwaist.join(', ')}`);
});
