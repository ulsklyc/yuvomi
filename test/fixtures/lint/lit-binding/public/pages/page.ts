// LIT-BINDING fixture: a binding where lit cannot keep a part (lit.dev, "Valid expression locations").
import { html, render } from 'lit-html';
import { live } from 'lit-html/directives/live.js';

const tag = 'p';
const name = 'title';
const text = 'Tom & Jerry';
const on = true;
// Where a tag name belongs.
render(html`<${tag}>x</p>`, document.body); // bind-1
render(html`<p>x</${tag}>`, document.body); // bind-2
render(html`<x-${tag}></x-a>`, document.body); // bind-3
// Where an attribute name belongs.
render(html`<p ${name}="a"></p>`, document.body); // bind-4
render(html`<p data-${name}="a"></p>`, document.body); // bind-5
render(html`<p ${name}-x="a"></p>`, document.body); // bind-6
// Content lit does not update: <template>, <textarea>, contenteditable, a comment.
render(html`<template>${text}</template>`, document.body); // bind-7
render(html`<template><p class=${name}></p></template>`, document.body); // bind-8
render(html`<template><template></template>${text}</template>`, document.body); // bind-17
render(html`<textarea>${text}</textarea>`, document.body); // bind-9
render(html`<div contenteditable>${text}</div>`, document.body); // bind-10
render(html`<div contenteditable="true"><b>${text}</b></div>`, document.body); // bind-11
render(html`<div contenteditable="true" contenteditable="false">${text}</div>`, document.body); // bind-18
render(html`<div contenteditable="plaintext-only"><span contenteditable="inherit">${text}</span></div>`, document.body); // bind-19
render(html`<div contenteditable="tr&#x75;e">${text}</div>`, document.body); // bind-20
render(html`<!-- ${text} -->`, document.body); // bind-12
// The same attribute twice on one element: the parser keeps the first.
render(html`<p class="a" class=${name}></p>`, document.body); // bind-13
render(html`<button @click=${() => {}} @click=${() => {}}>x</button>`, document.body); // bind-14
// value= on a field is its default, not what it shows once the user typed.
render(html`<input value=${text}>`, document.body); // bind-15
render(html`<input type="text" value="${text}">`, document.body); // bind-16

// Silent: element, property, boolean and event bindings, attributes on <template>/<textarea>
// themselves, content after them, contenteditable="false", the same name with another prefix,
// value on <option> and <button>, a `<` in text followed by a space.
render(html`<p ${live(text)}></p>`, document.body);
render(html`<input .value=${live(text)} ?disabled=${on} @input=${() => {}}>`, document.body);
render(html`<template id=${name}>static</template><p>${text}</p>`, document.body);
render(html`<textarea id=${name} .value=${text}></textarea><p>${text}</p>`, document.body);
render(html`<div contenteditable="false">${text}</div><div contenteditable></div><p>${text}</p>`, document.body);
render(html`<template><template></template></template><p>${text}</p>`, document.body);
// A bound contenteditable is decided at run time, not here (Codex on #3055).
render(html`<div contenteditable=${on ? 'true' : 'false'}>${text}</div>`, document.body);
render(html`<div contenteditable><span .contentEditable=${'false'}>${text}</span><i ?contenteditable=${on}>${text}</i></div>`, document.body);
// Attribute, property and event parts on a descendant survive an edit; only child content is lost (Codex on #3055).
render(html`<div contenteditable><span @input=${() => {}} class=${name} .title=${name}>x</span></div>`, document.body);
// A void element has no content: its contenteditable opens no region (Codex on #3055).
render(html`<hr contenteditable><p>${text}</p><br contenteditable="true"><p>${text}</p>`, document.body);
// A descendant that opts out is not editable; textarea text inside an editor is text (Codex on #3055).
render(html`<div contenteditable><span contenteditable="false">${text}</span></div>`, document.body);
// The parser decodes a numeric character reference in the value (Codex on #3055).
render(html`<div contenteditable><span contenteditable="&#102;alse">${text}</span><b contenteditable="&#70alse">${text}</b></div>`, document.body);
// An unknown value is the inherit state (HTML: contenteditable), not true (Codex on #3055).
render(html`<div contenteditable="inherit">${text}</div><p contenteditable="no">${text}</p>`, document.body);
render(html`<div contenteditable><textarea><div></textarea></div><p>${text}</p>`, document.body);
render(html`<textarea><!-- </textarea><p>${text}</p>`, document.body);
render(html`<textarea></textareax><!-- </textarea><p>${text}</p>`, document.body);
// An end tag also closes a child left open (<p> without </p>).
render(html`<div contenteditable><p>a</div><p>${text}</p>`, document.body);
render(html`<p class=${name} .class=${name}></p>`, document.body);
render(html`<select><option value=${name}>a</option></select><button value=${name}>b</button>`, document.body);
render(html`<p>1 < ${text}</p>`, document.body);
render(html`<p><!-- note --> ${text}</p>`, document.body);
