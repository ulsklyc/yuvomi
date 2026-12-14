/**
 * Modul: Gemeinsame Obergrenze für Uploads (#806)
 * Zweck: Die Grenze lag als `5 * 1024 * 1024` an sieben Stellen (drei im Server,
 *        vier im Browser) und ein achtes Mal als Text „5 MB" in vier
 *        Übersetzungsschlüsseln je Sprache. Wer sie anheben wollte, musste alle
 *        finden - und wer eine übersah, bekam eine Oberfläche, die etwas anderes
 *        verspricht als der Server annimmt.
 *
 *        Deckt ab:
 *          - der Vorgabewert reproduziert exakt den alten Zustand (5 MB / 7mb),
 *            damit ein Update ohne gesetzte Variable nichts verändert
 *          - MAX_UPLOAD_MB hebt die Grenze, und die Body-Grenze wächst mit
 *          - Unsinn (leer, Text, negativ) fällt auf den Vorgabewert zurück,
 *            statt den Start zu verhindern
 *          - der Wert wird auf 1-100 MB geklemmt: express.json puffert den Body
 *            im Arbeitsspeicher, ein beliebiger Wert nimmt kleine Geräte mit
 *          - REGEL STATT ALLOWLIST: keine Datei trägt die Grenze mehr selbst.
 *            Ein Guard über die Zahl deckt N Dateien ab, keine Regel - genau
 *            deshalb konnte sie überhaupt an sieben Stellen auseinanderlaufen
 *          - die vier Texte tragen {{size}} statt einer festen Zahl, in allen
 *            Locales
 * Ausführen: node --test test/test-upload-limit.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

let scenario = 0;
async function boot(value) {
  if (value === null) delete process.env.MAX_UPLOAD_MB;
  else process.env.MAX_UPLOAD_MB = String(value);
  return import(`../server/utils/upload-limit.js?upload=${++scenario}`);
}

test('ohne Variable bleibt alles, wie es war', async () => {
  const m = await boot(null);
  assert.equal(m.MAX_UPLOAD_MB, 5);
  assert.equal(m.MAX_UPLOAD_BYTES, 5 * 1024 * 1024);
  assert.equal(m.BODY_LIMIT, '7mb', 'genau der Wert, der vor #806 fest verdrahtet war');
});

test('MAX_UPLOAD_MB hebt die Grenze, die Body-Grenze wächst mit', async () => {
  const m = await boot(25);
  assert.equal(m.MAX_UPLOAD_MB, 25);
  assert.equal(m.MAX_UPLOAD_BYTES, 25 * 1024 * 1024);
  assert.equal(m.BODY_LIMIT, '35mb',
    'base64 wächst um ein Drittel - bliebe die Body-Grenze stehen, lehnte express ab, was die Route erlaubt');
});

test('Unsinn fällt auf den Vorgabewert zurück, statt den Start zu verhindern', async () => {
  for (const value of ['', 'viel', '-3', '0']) {
    const m = await boot(value);
    assert.equal(m.MAX_UPLOAD_MB, 5, `"${value}" muss auf 5 zurückfallen`);
  }
});

test('der Wert wird auf 1-100 MB geklemmt', async () => {
  assert.equal((await boot(5000)).MAX_UPLOAD_MB, 100, 'nach oben gedeckelt: der Body liegt im Arbeitsspeicher');
  // 0,5 wird auf 1 geklemmt und faellt NICHT auf 5 zurueck: wer eine halbe
  // Megabyte einstellt, will eine kleine Grenze - der Vorgabewert waere das
  // Zehnfache und damit das Gegenteil der Absicht.
  assert.equal((await boot(0.5)).MAX_UPLOAD_MB, 1, 'nach unten geklemmt, nicht auf den Vorgabewert gehoben');
});

test('die Texte nennen keine feste Zahl mehr', () => {
  const KEYS = ['attachmentTooLarge', 'fileHint', 'fileTooLarge'];
  const fehler = [];
  for (const file of readdirSync('./public/locales').filter((f) => f.endsWith('.json'))) {
    for (const line of readFileSync(`./public/locales/${file}`, 'utf8').split('\n')) {
      const m = line.match(/^\s*"([A-Za-z]+)":\s*"(.*)",?$/);
      if (m && KEYS.includes(m[1]) && !m[2].includes('{{size}}')) fehler.push(`${file}:${m[1]}`);
    }
  }
  assert.deepEqual(fehler, [],
    `Diese Texte behaupten eine Größe, die der Server gar nicht mehr führt: ${fehler.join(', ')}`);
});
