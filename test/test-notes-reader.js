/**
 * Test: Notizen Reader-Modus (Discussion #507)
 *
 * Deckt ab:
 *  - renderMarkdownLight erzeugt Blockstruktur (Grundlage der Leseansicht)
 *  - nested lists up to four levels and fenced code blocks (#3794)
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

// ── nested lists (#3794) ────────────────────────────────────────────────

/** The markup without its classes: what is nested in what. @param {string} text */
const shape = (text) => renderMarkdownLight(text).replace(/ class="[^"]*"/g, '');

const FOUR = '<ul><li>a<ul><li>b<ul><li>c<ul><li>d</li></ul></li></ul></li></ul></li></ul>';

test('a list nests up to four levels, indented by two spaces, four spaces or a tab', () => {
  assert.equal(shape('- a\n  - b\n    - c\n      - d'), FOUR);
  assert.equal(shape('- a\n    - b\n        - c\n            - d'), FOUR);
  assert.equal(shape('- a\n\t- b\n\t\t- c\n\t\t\t- d'), FOUR);
  assert.equal(shape('* a\n\t* b\n        * c\n\t\t\t* d'), FOUR, 'a tab reaches the next multiple of four, like four spaces');
});

test('a list deeper than four levels stays on the fourth, and no item is lost', () => {
  assert.equal(
    shape('- a\n  - b\n    - c\n      - d\n        - e\n          - f\n    - g\n- h'),
    '<ul><li>a<ul><li>b<ul><li>c<ul><li>d</li><li>e</li><li>f</li></ul></li><li>g</li></ul></li></ul></li><li>h</li></ul>',
  );
});

test('numbered, bulleted and checklist items nest in each other', () => {
  assert.equal(
    shape('1. a\n   - b\n     1) c\n2. d'),
    '<ol><li>a<ul><li>b<ol><li>c</li></ol></li></ul></li><li>d</li></ol>',
    'the numbering of the outer list goes on after the nested one',
  );
  const box = '<span aria-hidden="true"></span>';
  assert.equal(
    shape('- [ ] a\n  1. b\n  - [x] c\n    - d'),
    `<ul><li>${box}<span>a</span><ol><li>b</li></ol><ul><li>${box}<span>c</span><ul><li>d</li></ul></li></ul></li></ul>`,
    'another kind on the same level is a list of its own inside the same parent',
  );
});

test('an uneven indent keeps the order and never opens a level by one space', () => {
  assert.equal(shape('- a\n - b\n- c'), '<ul><li>a</li><li>b</li><li>c</li></ul>');
  assert.equal(shape('- a\n    - b\n  - c\n- d'), '<ul><li>a<ul><li>b</li><li>c</li></ul></li><li>d</li></ul>', 'half way back is still under a');
  assert.equal(shape('    - a\n- b\n  - c'), '<ul><li>a</li><li>b<ul><li>c</li></ul></li></ul>', 'an indented first item is on the first level');
});

test('a nested list ends where a flat one does, with every tag closed', () => {
  assert.equal(shape('- a\n  - b\ntext'), '<ul><li>a<ul><li>b</li></ul></li></ul><p>text</p>');
  assert.equal(shape('- a\n  - b\n\n# c'), '<ul><li>a<ul><li>b</li></ul></li></ul><div>c</div>');
});

test('an underline over several lines is closed in each item, so every box stays a child of its own item', () => {
  const box = '<span aria-hidden="true"></span>';
  assert.equal(shape('- [ ] <u>a\n- [x] b</u>\n- [x] c'),
    `<ul><li>${box}<span><u>a</u></span></li><li>${box}<span><u>b</u></span></li><li>${box}<span>c</span></li></ul>`);
  assert.equal(shape('- <u>a\n  - b'), '<ul><li><u>a</u><ul><li><u>b</u></li></ul></li></ul>', 'never closed: it runs on, as before');
  assert.equal(shape('<u>a\nb</u>\nc'), '<p><u>a</u><br><u>b</u><br>c</p>');
  assert.equal(shape('a</u> <u>b</u>'), '<p>a <u>b</u></p>', 'a lone end is not shown');
});

test('the markup of a flat list is what it was', () => {
  assert.equal(
    renderMarkdownLight('- a\n- b\n\n1. c\n\n- [x] d'),
    '<ul class="note-md-ul"><li>a</li><li>b</li></ul><ol class="note-md-ol"><li>c</li></ol>'
    + '<ul class="note-md-ul note-md-checklist"><li class="note-md-check is-checked"><span class="note-md-box" aria-hidden="true"></span><span>d</span></li></ul>',
  );
});

// ── fenced code blocks (#3794) ──────────────────────────────────────────

/** @param {string} code */
const block = (code) => `<pre class="note-md-pre"><code>${code}</code></pre>`;

test('lines between two fences are one code block, letter for letter', () => {
  assert.equal(
    renderMarkdownLight('a\n```\nx = 1\n\n    y = 2\n```\nb'),
    `<p class="note-md-p">a</p>${block('x = 1\n\n    y = 2')}<p class="note-md-p">b</p>`,
  );
  assert.equal(renderMarkdownLight('```js\r\nx\r\n```'), block('x'), 'the language is not shown');
  assert.equal(renderMarkdownLight('```\n```'), block(''));
});

test('nothing inside a fence is read as markdown', () => {
  const code = '# a\n- b\n- [ ] c\n1. d\n&gt; e\n---\n**f** *g* ~~h~~ `i` [j](https://example.com) &lt;u&gt;k&lt;/u&gt;';
  const typed = code.replace(/&gt;/g, '>').replace(/&lt;/g, '<');
  assert.equal(renderMarkdownLight(`\`\`\`\n${typed}\n\`\`\``, { checklist: { interactive: true } }), block(code));
});

test('a line inside a fence counts, so the box after it ticks its own line', () => {
  const html = renderMarkdownLight('```\n- [ ] a\n```\n- [ ] a', { checklist: { interactive: true } });
  assert.deepEqual([...html.matchAll(/data-md-line="(\d+)"/g)].map((m) => m[1]), ['3']);
});

test('a fence nobody closed runs to the end of the note', () => {
  assert.equal(renderMarkdownLight('- a\n  - b\n```\n**c**\nd'), `<ul class="note-md-ul"><li>a<ul class="note-md-ul"><li>b</li></ul></li></ul>${block('**c**\nd')}`);
  assert.equal(renderMarkdownLight('a\n```'), `<p class="note-md-p">a</p>${block('')}`);
});

test('only a fence closes a fence: at least as long, with nothing behind it', () => {
  assert.equal(renderMarkdownLight('````\n```\na\n```\n````\nb'), `${block('```\na\n```')}<p class="note-md-p">b</p>`);
  assert.equal(renderMarkdownLight('```\n```js\na\n`````  '), block('```js\na'));
  assert.equal(renderMarkdownLight('```a``` b'), '<p class="note-md-p">``<code class="note-md-code">a</code>`` b</p>', 'three backticks inside a line open nothing');
});

test('an indented fence gives its own indent back, and no more', () => {
  assert.equal(renderMarkdownLight('  ```\n  a\n    b\nc\n  ```'), block('a\n  b\nc'));
});

// ── no HTML from a note is run (#3794) ──────────────────────────────────

test('a note cannot bring markup of its own, neither nested nor fenced nor as a language', () => {
  const payloads = [
    '<script>alert(1)</script>', '<img src=x onerror=alert(1)>', '"><svg onload=alert(1)>', "' onmouseover='alert(1)",
    '" autofocus onfocus="alert(1)', '</code></pre><script>alert(1)</script>', '</li></ul><iframe srcdoc="x">', '[a](javascript:alert(1))',
  ];
  // The tags the renderer writes itself, with the attributes it writes; everything else is text.
  const own = /<\/?(?:ul|ol|li|p|br|pre|code|span)(?: class="[a-z -]+")?(?: aria-hidden="true")?(?: role="img" aria-label="[^"<>]*")?>|<button type="button" class="note-md-box" role="checkbox" aria-checked="false" data-md-line="\d+" data-md-checked="0" aria-label="[^"<>]*"><\/button>/g;
  for (const p of payloads) {
    const texts = [
      `- a\n  - ${p}\n    1. ${p}\n      - [ ] ${p}\n        - ${p}`,
      `\`\`\`\n${p}\n\`\`\``, `\`\`\`\n${p}`, `\`\`\`${p}\na\n\`\`\``, `- a\n  \`\`\`${p}\n  ${p}`,
    ];
    for (const text of texts) {
      for (const checklist of [undefined, { interactive: true }, { stateLabels: { checked: 'done', unchecked: 'open' } }]) {
        const html = renderMarkdownLight(text, { checklist });
        assert.doesNotMatch(html.replace(own, ''), /[<>"']/, `${JSON.stringify(text)} left markup in ${html}`);
        assert.doesNotMatch(html, /href=/);
      }
    }
  }
  assert.doesNotMatch(renderMarkdownLight('```" onclick="alert(1)\na\n```'), /onclick/, 'the language goes nowhere');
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

