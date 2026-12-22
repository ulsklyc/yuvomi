/**
 * Test: Notizen Reader-Modus (Discussion #507)
 *
 * Deckt ab:
 *  - renderMarkdownLight erzeugt Blockstruktur (Grundlage der Leseansicht)
 *  - i18n: neue Keys in ALLEN Locales (de ist Referenz), nicht leer
 *
 * Umschalter, Startansicht, Dialogbreite und die Stile der Leseansicht misst
 * test:notes-page an der gezeichneten Seite (Notizen PR 3).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { renderMarkdownLight } from '../public/utils/html.ts';

const NEW_KEYS = ['viewNote', 'modeRead', 'modeEdit', 'modeSwitchLabel', 'readEmpty'];

test('renderMarkdownLight renders markdown blocks used by the reader view', () => {
  const html = renderMarkdownLight('# Titel\n\n- eins\n- zwei');
  assert.match(html, /note-md-h1/, 'heading should render');
  assert.match(html, /note-md-ul/, 'list should render');
  assert.match(html, /eins/);
  assert.equal(renderMarkdownLight(''), '', 'empty content renders nothing');
});

test('all locales define the new notes reader keys (non-empty)', async () => {
  const dir = new URL('../public/locales/', import.meta.url);
  const files = (await readdir(dir)).filter((f) => f.endsWith('.json'));
  assert.ok(files.length >= 20, 'expected the full locale set');

  for (const file of files) {
    const json = JSON.parse(await readFile(new URL(file, dir), 'utf8'));
    const notes = json.notes ?? {};
    for (const key of NEW_KEYS) {
      assert.equal(typeof notes[key], 'string', `${file}: notes.${key} must be a string`);
      assert.ok(notes[key].trim().length > 0, `${file}: notes.${key} must not be empty`);
    }
  }
});

