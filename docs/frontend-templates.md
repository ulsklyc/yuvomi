# Frontend templates with lit-html

How Yuvomi draws a component with [lit-html](https://lit.dev/docs/libraries/standalone-templates/) instead of markup strings. The first user was the quick-links manager (`public/components/quick-links-manager.ts`); since Phase 4 the pages (`public/pages/<name>/`) draw with it too, except the calendar, which still builds markup strings. In the settings the frame (`public/settings/shell/`) and the builders the sheets share (`public/settings/components.ts`) draw with it; the sheets themselves (`public/settings/pages/`) and the remaining components follow one at a time. Most conventions below are held by a lint rule (seen red against a fixture) or by a browser test, named with the convention. Two are prose only, marked as such: no free text in `style`, and no `value=` attribute on a field.

lit-html is a template library, not a framework: no virtual DOM, no components, no build step of its own. It is pinned exactly (`package.json`, `IMPORTED_PACKAGES` in `test/test-vendor-policy.js`) and bundled by Vite like any other import.

## Why: the template is the escaping

lit-html parses only the static strings of a template literal as HTML. Every `${...}` is a value: text, an attribute, a property or an event listener. A user's name bound as `${link.name}` is set as text and can never become markup. That replaces `esc()` for everything a template draws (the manager went from 32 `esc(` calls to 0).

Four spellings take that guarantee back, and a fifth rule keeps bindings where lit can keep them. Each is a hard lint rule under `public/**` and sees lit's tags and `render()` under any local name: a named import from `lit-html` (the package exports no other path to them), a namespace import (`lit.html`), or a `const` alias, also one declared after the function that uses it (`scripts/oxlint-rules/lit-template.mjs`, fixtures under `test/fixtures/lint/lit-*`, `npm run test:lint-baseline`).

| Rule | Red | Do instead |
|---|---|---|
| `LIT-UNSAFE` | `unsafeHTML`, `unsafeSVG`, `unsafeMathML`, `unsafeStatic`, anything from `lit-html/static.js`; a property binding to `innerHTML` or `outerHTML`, anywhere in its value; `srcdoc`; a facade that hands on `html`/`svg`/`mathml`/`render` (`export { html }`, `export *`, `export const h = html`, `export default render`: it would hide its users' templates from these rules) | bind the value, or build the node and bind it (see "Foreign markup" below) |
| `LIT-URL` | a binding that starts the value of a URL attribute (`href`, `src`, `action`, `formaction`, `xlink:href`, `poster`, ...), quoted or not, with spaces or not, attribute or property, or the `to` of an `<set>`/`<animate>` on `href` (an `attributeName` that holds a character reference counts as `href`); a second binding in the same URL value; static text after `safeUrl()` other than a path, query or fragment right behind it (`${safeUrl(x)}:y`); static text before a binding that is not on the allowlist below (`java${x}`, `jav\tascript:`, `&#106;ava`); any binding to `srcset`, to the `values` list of an animation on `href` or to an inline handler attribute (`onclick=${...}`); `safeUrl` that is not the import from `utils/safe-url` (a parameter or local of that name is not) | `href=${safeUrl(link.url)}` (one binding, the whole URL); events as `@click=${fn}` |
| `LIT-ESC` | `esc()` inside a binding: lit escapes once more, the user sees `&amp;` | bind the raw value |
| `LIT-CONTAINER` | a second writer (`append`, `replaceChildren`, `insertAdjacentHTML`, `textContent =`, also as `el['textContent']`, ...) on an element given to `render()` in the same file; the element is found by scope, so the same name in another function or class is another element, and `insertAdjacent*('beforebegin' / 'afterend')` writes beside it, not into it | give what sits beside lit's content an element of its own |
| `LIT-BINDING` | a binding where lit keeps no part (lit.dev, "Valid expression locations"): where a tag name (`<${tag}>`, `</${tag}>`) or an attribute name (`<p ${name}="a">`, `data-${x}`) belongs, inside a comment, inside `<template>` or `<textarea>` content, as child content of a contenteditable element (`""`, `true` or `plaintext-only`; another value than `false` inherits) (silent: a descendant's attribute, property or event binding, a descendant with `contenteditable="false"`, `contenteditable` on a void element, and a bound `contenteditable=${on}`, `?contenteditable` or `.contentEditable`, which is decided at run time); a binding on an attribute the element names twice (the parser keeps the first); `value=${v}` on `<input>` (the default value, not what the field shows once the user typed) | write each tag out; bind a fixed attribute or a property; `.value=${live(v)}`; render `<template>` content where it is shown |

The `innerHTML`/`outerHTML` ban (hook, `HTML-STRING-WRITE`, `test:frontend-audit`) still holds everywhere.

## URLs: `safeUrl()`

lit sets an attribute value as it is and does not filter `javascript:`. `safeUrl()` (`public/utils/safe-url.ts`) parses with the WHATWG URL parser and lets through `http:`, `https:`, `mailto:`, `tel:` and relative URLs; everything else becomes `about:blank`. The server stores quick-link URLs normalized to http(s); `safeUrl()` is the gate at the binding all the same, so a value from an older version, an import or another field cannot run script.

A value whose static start decides the scheme needs no `safeUrl()`. The rule reads that as an allowlist, not as a list of bad schemes: `http:`, `https:`, `mailto:`, `tel:`, `webcal:` (a calendar feed), or a relative start whose first `/`, `?` or `#` follows nothing but scheme characters (`href="/links/${id}"`, `href="?q=${q}"`). Everything else is red, because the browser drops tab and newline in a URL and decodes character references: `java${x}`, `jav\tascript:` and `&#106;ava` all end up as `javascript`. Write a static URL out plainly. The rules find a binding's place the way lit does, with a small state machine over the template's static text, so `href=` in running text, in a comment or inside another attribute's value is text.

## Who owns a container

`render(template, container)` makes lit the only writer of `container`. lit keeps markers (comments) inside it and finds its parts by them on the next render; another writer moves or removes them and the next render throws or draws in the wrong place (`LIT-CONTAINER`).

When a container must hold more than lit's content, lit gets a host of its own:

```ts
const host = document.createElement('div');
host.className = 'renderer-host';           // display: contents (layout.css)
const footer = document.createElement('div');
body.append(host, footer);                   // the body has two children...
render(view.body(), host);                   // ...and lit owns only the host
render(view.footer(), footer);
```

`.renderer-host` adds no box, so the parent's flex or grid still spaces lit's nodes. A child combinator (`.modal-panel__body > x`) does not see through it; use a descendant selector there.

## One render path per state change

A component keeps its state in memory (`state.items`, `state.savedIds`, ...) and has one function that draws it. Every change updates the state and calls that function; nothing reads state back from the DOM, and nothing rebuilds the component by calling its opener again. `test:quick-links-browser` counts the rebuilds per state change with a `MutationObserver` (plan K3).

Lists use `repeat(items, (item) => item.id, (item) => html`...`)` with a stable key, so a row keeps its DOM node (and its focus) across renders. A list without a key reuses nodes by position and moves the focus to a different row.

## Form fields: `live()` and the value follows the input

A field the user types into is bound as a property with `live()`: `.value=${live(state.url)}`. The state follows every `input` event. Without `live()`, lit compares with the value it set last time and keeps an edited field when the state did not change; without the `input` handler, the next render (a colour pick, a symbol) puts the old value back. `test:quick-links-browser` holds that a typed value survives a render.

Do not bind `value=` as an attribute on a field: it sets the default value, not the current one (prose only; `eslint-plugin-lit`'s `no-value-attribute` would hold it).

## Text and i18n

`t('key')` is bound as text: `${t('quickLinks.add')}`, never `esc(t(...))`. Attributes are quoted (`aria-label="${t('...')}"`); `test:control-dialect` reads quoted attribute bindings. Property, boolean and event bindings (`.value=`, `?hidden=`, `@click=`) stay unquoted.

A `style` binding takes only values the schema already restricts (the quick-link colour is `#RRGGBB`, `optionalHexColor` in `server/openapi/schemas/quicklinks.ts`); a free-text value never goes into `style` (prose only: no rule holds this; the CSP stops script, not CSS `style-src` allows inline styles, which lit's `style` bindings also rely on).

## Foreign markup

Code that only exists as a markup string (the shared colour picker, `utils/color-picker.ts`) enters a template in child position through `foreign(markup)` (`public/utils/lit-draw.ts`), inside an `<svg>` through `foreignSvg(markup)`. Both parse the string into nodes, so the escaping rules of string markup still hold inside the helper that built it. lit owns the slot, the helper owns its subtree. Icons are nodes as well, bound inside `guard()` so they are created once.

## Icons arrive with the draw

`draw()` and `elementsOf()` (`public/utils/lit-draw.ts`) turn the Lucide placeholders of the nodes they draw into SVGs (#3319). A page calls no `createIcons` for what a draw put in. `DRAW-ICONS` (`scripts/oxlint-rules/draw-icons.mjs`, hard, `public/**`) reports a `createIcons({ el: x })` whose previous statement is `draw(x, ...)` (replacing) or `const x = elementsOf(...)` (#3337). A call stays where it also covers nodes made another way: `insertAdjacentHTML`, `createElement` plus `data-lucide`, an insertAdjacent position of `draw()`, or a list that passes `{ icons: false }` because it draws its icons in sight order. The rule does not follow a container into its descendants or past a statement in between.

## The dialog: `mount` and the signal

A dialog drawn by lit opens with `openModal({ mount(body, lifecycle) { ... } })` instead of `content`. `mount` runs once per open with the empty body in the document, before the dialog lifts the footer, draws the icons, plans the first focus and takes the dirty base, so all of them see the drawn body.

`lifecycle.signal` (an `AbortSignal`) falls when the dialog closes, is replaced by a newer dialog, a navigation begins, or the page goes; a dialog still open at that moment closes with it. Everything that hangs on the dialog listens to it:

- a fetch whose answer would draw into the dialog takes `{ signal }`, or checks `signal.aborted` before it draws;
- the draw function returns early once the signal fell;
- on abort, each root part from `render()` is disconnected (`part.setConnected(false)`); the DOM stays for the exit animation and leaves with the overlay.

A dialog that opens after an answer (save, then show the list again) takes `beginModalOpen()`, so a newer open wish wins over an older answer. The wish ends as soon as a navigation begins (`leaveModalRoute()`, called by the router before the next page's module has loaded), also for a soft navigation between settings sheets or tabs. The token API it replaces (`captureOpenContext()` / `isModalContextCurrent()`) is a sinking baseline (`MODAL-TOKEN`); new code uses the signal. `captureModalContext()` with `closeModal({ context })` and `isOwnModalOpen()` stay for "is this still my dialog" (#1997) until Phase 4 gives them a signal-based successor.

## Focus and ARIA

After a change the focus goes where the WAI-ARIA Authoring Practices put it for a list: back to the row that was edited, after a delete to the next row, else the previous one, else the "add" button. `repeat()` moves rows with `insertBefore`; a moved focused element loses the focus, so the draw function puts it back on the element that had it (`drawKeepingFocus`). Labels that carry a position (`aria-label` of a drag handle) are part of the template and follow the state. `test:dialog-a11y-browser` runs axe over the manager and its form.

## Sortable lists: `rendererOwned`

SortableJS moves the dragged row in the DOM itself; `repeat()` keeps two markers around each row and moves rows only by them. `makeSortable(list, { rendererOwned: true, onEnd })` (`public/utils/sortable.ts`) puts the row back where it was picked up before `onEnd`, and the caller draws the new order from its state (the same pattern as SortableJS' Vue binding). Without it, the next drag moves the wrong rows (`test:quick-links-browser`, counter-checked red without the option).

## Tests run in a browser

lit-html needs a real DOM; `test/mini-dom.js` is not one. A component drawn by lit is tested in a browser suite on the built app (`test:quick-links-browser`, `test:modal-signal-browser`, `test:dialog-a11y-browser`, all in `test:document-guards`; the first two also in the CI job `renderer-browser`) or in the component harness (`test:component-harness`, in both as well). A page drawn by lit is held by its golden master (`test:page-golden`, CI job `page-golden`: markup and computed style per seed state) and by behaviour suites that run the page. Node suites that read markup strings do not cover it.

## Not covered by a rule

- Markup the HTML parser repairs (an unclosed element, a `<p>` around a `<div>`): no rule checks a template for valid HTML. The browser harness tests (`test/component-harness.js`) and the golden master see what the parser made of it. `eslint-plugin-lit` was not added for this (#3047): its rules beyond `no-invalid-html` are `LIT-BINDING`, and it would bring `eslint` as a peer with 84 packages.
- A write outside the template text: a directive or `ref()` callback that calls `setAttribute('href', v)` or sets `el.href`. Keep URL writes in the template, where `LIT-URL` sees them.
- `style=${...}` with free text (see "Text and i18n").
- An `attributeName` of `<set>`/`<animate>` that is itself bound.
- `esc()` called in a helper whose result is then bound (a callback of `map`/`flatMap`/`repeat` whose result lit renders is red, #3050), a container reached under another expression or written through a descendant (`host.querySelector('ul').append(x)`), a dynamic `import()` of an unsafe directive. The head of `scripts/oxlint-rules/lit-template.mjs` lists what the rules do not see.

`safeUrl()` checks the scheme, not the destination: `//other.example` stays a valid link. That is right for links the user entered; it is not a gate for `<script src>`, `<iframe src>` or `<base href>`, which the CSP keeps to the own origin.
