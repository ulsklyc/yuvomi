# Yuvomi Page Composition System

Spatial composition standard for Yuvomi application pages and third-party extension modules.

**Visual language** lives in [`DESIGN.md`](../DESIGN.md) and [`public/styles/tokens.css`](../public/styles/tokens.css).  
**Spatial composition** lives here, in layout primitives, and in [`public/utils/page-layout.ts`](../public/utils/page-layout.ts).

```text
DESIGN SYSTEM
├── Visual language          → DESIGN.md + tokens.css
└── Page Composition System  → PAGE-COMPOSITION.md + layout primitives + audit
```

Budget core is **not** the reference implementation. It migrates as an offender alongside other modules.

---

## Part A - Composition Principles

### Principle Zero

> **A page is composed from a small set of spatial primitives. Individual modules may provide content and module-specific components, but must not define their own page geometry.**

A module owns: data, components, content, local interactions.

A module does **not** own: page width, horizontal alignment, global spacing, position vs shell, breakpoints, page header geometry, page grid.

```text
OK:   Module → Page → PageHeader + PageBody → module content
BAD:  Module → custom .page { width; padding; margin; breakpoint; absolute }
```

### Five spatial levels

```text
Application
└── ApplicationShell        # nav, chrome, viewport, overlays - NEVER module-owned
    └── Page                # composition mode, width token, gutters, header/body rhythm
        ├── PageHeader      # title, context, actions, nav - shares composition context with body
        └── PageBody
            └── Section     # semantic group; no page geometry
                └── Group
                    └── Component  # internal layout only
```

### Composition modes (exactly one per page)

| Mode | Purpose | Width token |
|------|---------|-------------|
| `reading` | contacts, recipes, birthdays, forms | `--layout-reading` (~720px) |
| `data` | extension manifests only - no core page (width rule, DESIGN.md) | `--layout-content` (~960px) |
| `dashboard` | KPI grids, health, analytics | `--layout-wide` (~1200px) |
| `form` | complex forms inside reading column | `--layout-reading` |
| `split` | master/detail; stacks on mobile | split rails |
| `full` | calendar, tasks, notes, schedule, documents, subscriptions, immersive | usable width |

The composition modes are the implementation of three **width regimes** (DESIGN.md, "Die
Breitenregel", 2026-09-26): *Lesemass* (`reading`, `form`), *Liste + Detail*
(`.app-page--list-detail` on a reading or full root plus `public/utils/master-detail.ts`; the
detail column appears once the page itself is at least `--layout-split-threshold` wide) and
*Flaeche* (`full`, `dashboard`). Every page behind the shell is assigned to exactly one of them
in the table in DESIGN.md; PAGE-017 to PAGE-019 hold table and code together.
| `full` | calendar month, kanban, notes masonry, schedule, documents browser, immersive | usable width |

**Columns inside the wide measure** (2026-10-05). A module made of short lists - rewards,
waste, housekeeping - is not a reading page with an empty right half: it declares `dashboard`
plus `app-page--columns` on the root and puts its content into `.page-columns`
(`pageColumnsFrame()`). The list sits in the first track, capped at `--layout-reading`; from
`--layout-split-threshold` of module surface a side column runs to the module edge
(`--layout-rail-min` or wider). The header ends at the wide measure in **every** tab of the
module, so the docked primary action does not move when the tab changes. A tab without a second
piece of existing content leaves the side column empty rather than stretching its list or
inventing content. No tab switches `--page-measure` or a header modifier (PAGE-020).

Decided on 2026-10-05: the housekeeping **staff** tab is such a tab. It is a short list of
master data with the character of a form, and a readable column (about 612px) is the right
width for it; it gets a side column only when the module has a second piece of content that
belongs there.

The housekeeping **tasks** tab is one as well: the figures "Due" and "Done this month" that stood
beside the list from 2026-10-07 repeated what the list and the visits tab already say, so since
#2364 the track stays empty there.

Arbitrary values such as `max-width: 843px` are prohibited.

### Primary alignment edge

PageHeader, PageBody, and primary sections share one vertical axis. Components must not introduce a page-level axis.

### Full-bleed

Only via the explicit pattern `.page-section--bleed`. Negative margins for layout compensation are prohibited.

### Spacing rhythm

Component / Group / Section / Page - semantic distance equals spatial distance. Use layout tokens, not ad-hoc pixel values.

### Responsive behaviour

Responsive transformation is a property of the composition mode, not a module-local `@media (max-width: 637px)`.

### Components vs pages

**Components control internal layout; pages control external layout.**

### Extension declaration

Third-party modules declare intent; they do not implement geometry:

```json
{
  "page": {
    "composition": "reading",
    "width": "reading",
    "navigation": "standard",
    "responsive": "standard"
  }
}
```

The router applies the declaration (`mountExtensionPage` in `public/shell/router/render-page.ts`): the
`container` handed to the module's `render()` is the `.app-page--<composition>` root,
`data-page-width` refines `--page-measure` inside the measured modes, and `context.page`
carries the normalized values. A module renders header and body into that root; it does not
create a second one.

### Blacklist

```text
❌ custom .page / page-container geometry
❌ arbitrary max-width / page margin / page padding
❌ negative margins to compensate for layout
❌ viewport-based positioning / absolute page-level layout
❌ module-owned breakpoints for page geometry
❌ changes to ApplicationShell
❌ custom page header outside approved primitives
❌ compensating for a core layout bug with local CSS
```

> **A module MUST NOT compensate for a core layout problem with local CSS.**

### Out of scope (v1 exceptions)

Documented exceptions - not forced through composition modes in v1:

- Shopping kitchen tabs shell
- Meals slot grid
- Settings SPA shell
- Auth chrome (login, setup, join, password reset)

---

## Part B - Implementation Contract

### Layout width tokens

Defined in [`public/styles/tokens/scale-and-layout.css`](../public/styles/tokens/scale-and-layout.css), a part of `tokens.css`:

| Token | Default | Role |
|-------|---------|------|
| `--layout-reading` | 720px | reading / form columns |
| `--layout-content` | 960px | data tables and wide lists |
| `--layout-wide` | 1200px | dashboard / KPI grids |
| `--layout-split-threshold` | 65rem | module surface from which list + detail and `.page-columns` show their second column |
| `--layout-rail-min` | 22.5rem | minimum width of the side column in `.page-columns` (the content width of a phone) |

Legacy aliases remain for one release cycle:

- `--content-max-width-narrow`: still the source value, `--layout-reading` reads it; new code uses
  `--layout-reading`
- `.page-measure--narrow` → reading mode compat class

### CSS primitives

Defined in [`public/styles/layout/page-composition.css`](../public/styles/layout/page-composition.css), a part of `layout.css`:

| Class | Role |
|-------|------|
| `.app-page` | page root; no module geometry |
| `.app-page--reading\|data\|dashboard\|form\|split\|full` | composition mode; sets `--page-measure` |
| `.app-page__body` | page body slot (mode-owned gutters) |
| `.page-measure` | caps width to `--page-measure` (left-aligned) |
| `.page-section` | semantic section; no page geometry |
| `.page-section--bleed` | explicit full-bleed band |
| `.page-toolbar--narrow` | header row ends at `--page-measure` via `::after`; the slots stay direct children (no rail element) |
| `.app-page--columns` | makes the page root the `module-surface` container for `.page-columns` |
| `.page-columns` | list track on the reading measure plus, from the split threshold, a side column to the module edge; `__main` and `__rail` are its two children, `--rail-first` keeps a summary above the list in the DOM (mobile) and beside it on desktop |

Mode modifiers set `--page-measure`:

- `reading`, `form` → `--layout-reading`
- `data` → `--layout-content`
- `dashboard` → `--layout-wide`
- `split`, `full` → `100%` (no measure; a length rather than `none`, because the
  header formulas in `.page-toolbar--narrow` subtract it in `calc()` - with `100%`
  they resolve to zero, so a narrow header is a no-op on these pages instead of an
  invalid declaration)

`split` puts the two-column grid on `.app-page__body` once the *page* is at
least 768px wide (a container query on the split root, not a viewport query:
beside the expanded sidebar a 1024px viewport leaves the page about 804px). The
body's first child is the master rail (up to `--layout-reading`, but never more
than half of the body), the second the detail rail; the header stays a full row
above. Below 768px of page width the body stacks. The split body carries the page gutter (`padding-inline: var(--page-inline-pad)`) like the
measured modes do, so the rails start on the same edge as the title; `full` is
the one mode whose body has no gutter, because there the page owns its edges.
`full` and `split` roots built with `renderAppPage()` take the shell height
(`height: 100%`), so a `flex: 1` body can host an internal scrollport without
module CSS sizing the page.

### JavaScript helpers

[`public/utils/page-layout.ts`](../public/utils/page-layout.ts):

| Export | Role |
|--------|------|
| `COMPOSITION_MODES` | the frozen list of the six modes |
| `compositionModeClass` | the `.app-page--<mode>` class for a mode |
| `renderAppPage` | page root with mode + `data-composition` |
| `renderPageHeader` | canonical `.page-toolbar`; title, center and actions are its direct children in every option combination |
| `renderPageTitle` | `.page-toolbar__title` |
| `renderPageActions` | `.page-toolbar__actions` |
| `renderPageBody` | `.app-page__body` |
| `renderPageSection` | `.page-section` (+ measure by default) |
| `renderListSection` | list section with measure cap |
| `renderMetricBand` | KPI band on the page measure |
| `renderPageColumns` | `.page-columns` with `main`, optional `rail` and `railFirst` |

These helpers return markup strings. A page drawn with lit-html uses the twins with
the same elements, classes and attributes: `appPageFrame`, `pageHeaderFrame`, `pageTitleFrame`,
`pageActionsFrame`, `pageBodyFrame`, `pageSectionFrame` and `listSectionFrame` in
[`public/utils/page-frame.ts`](../public/utils/page-frame.ts), and `pageColumnsFrame` in
[`public/utils/page-columns-frame.ts`](../public/utils/page-columns-frame.ts). `test:page-frame` and
`test:page-columns-frame` hold each pair equal, so a change to one goes into the other.

Modules must not set page width, gutters, or breakpoints. They pass content into these helpers.

### Deprecations (1-2 releases)

| Legacy | Replacement |
|--------|-------------|
| `.page-measure--narrow` | `.app-page--reading` |
| `.budget-list-section` | `.page-section` |

New code must not introduce legacy aliases. Reference page already omits `.page-measure--narrow`.

### Audit invariants

Enforced on the drawn pages in [`test/test-page-frame.js`](../test/test-page-frame.js); PAGE-005,
PAGE-008 and PAGE-016 (in both) in
[`test/test-frontend-audit.js`](../test/test-frontend-audit.js), and the router half of PAGE-012 in
[`test/test-shell-motion.js`](../test/test-shell-motion.js):

| ID | Invariant |
|----|-----------|
| PAGE-000 | The scope is not empty and covers nearly all pages |
| PAGE-001 | Page has exactly one composition mode |
| PAGE-002 | PageHeader and PageBody share composition context |
| PAGE-003 | Primary content does not define arbitrary width |
| PAGE-004 | The layout width tokens and primitives exist and are wired |
| PAGE-005 | Page does not define local breakpoints (allowlisted exceptions) |
| PAGE-006 | Page-level negative margins are prohibited |
| PAGE-006b | A page without a measure does not narrow its header |
| PAGE-007 | Helpers export the approved layout surface |
| PAGE-007b | A header keeps its slots as direct children, whatever the options |
| PAGE-008 | DESIGN.md links this document, and its relative links resolve |
| PAGE-009 | Responsive transformation follows composition mode |
| PAGE-010 | Full-bleed regions are explicitly declared (`--bleed`) |
| PAGE-011 | The exception list does not grow and names only real pages |
| PAGE-012 | The router applies what an extension manifest declares |
| PAGE-013 | A narrow header follows the measure of its page; `full`/`split` roots take the shell height |
| PAGE-014 | The page-layout helpers escape every attribute they emit |
| PAGE-015 | A tab panel inside a page declares the mode of that page |
| PAGE-016 | A page whose header runs full width puts nothing on the measure |
| PAGE-017 | Every page stands in exactly one of the three width regimes of DESIGN.md, and its code matches the regime |
| PAGE-018 | No core page declares the retired 960px measure (`data`) |
| PAGE-019 | The list + detail block queries the module surface at the threshold from tokens.css |
| PAGE-020 | One outer edge per module: no tab switches `--page-measure` or a header modifier, and a page using `.page-columns` declares `dashboard` and the container |

**Scope: every page behind the app shell.** The audit derives that set from
`public/shell/router/routes.ts` rather than from a list somebody has to remember: a route with
`requiresAuth: false` renders without navigation and is outside the contract, and
everything else is inside it. A page added tomorrow is covered on the day it gets
a route, without anyone adding it anywhere.

### The exception list only shrinks

Three pages predate the contract and do not satisfy it yet:

```js
export const COMPOSITION_PENDING = Object.freeze(['meals', 'settings', 'shopping']);
```

That list lives in `test/composition-pending.js`, and `test/test-page-frame.js` fails if it
grows. Migrating a page is therefore a deletion: remove the line, and the page is
held to the same rules as the rest. Progress is visible in the guard rather than
in a table that has to be kept honest by hand.

This is deliberate. An allowlist covers the files somebody remembered to add;
a rule covers the problem. The codebase has paid for that lesson twice already,
in the kitchen consolidation and in the budget guards.

### Worked example

[`public/pages/birthdays/shell.ts`](../public/pages/birthdays/shell.ts) is the cleanest page shell
to read if you want to see the composition in one piece. It carries no special
marker: it is audited by exactly the same rules as every other page, and nothing
in the production markup says otherwise.

Open **`/birthdays`** on a wide desktop (1440 / 1920) to see the structure:

```text
.app-page--reading.app-page--list-detail.app-page--fold-head
|- .page-toolbar.page-toolbar--narrow
|  |- .page-toolbar__title                <- direct children, no rail element:
|  |- .page-search                           the collapsing header and the
|  |- .page-toolbar__actions                 large title select `> .page-toolbar__title`
|  `- ::after                             <- holds the row end at --page-measure
`- .app-page__body
   `- .page-section--list.page-measure    <- .row-carrier list
```

There is no `.page-toolbar__rail` in this tree, and no option combination
produces one: the helper emits the slots directly under the toolbar in every
case, and with `narrow` the `::after` spacer holds the edge. An earlier draft
kept a rail box for `measured` without `narrow`; it made the title a grandchild
and hid it from the selectors that build the head seal and the dock title, so
the option and the element are gone (PAGE-007b, and a guard that fails on the
class names anywhere under `public/`). Do not recreate the wrapper by hand; if a
page ever needs one, `head-seal.ts`, `collapsing-header.ts` and `typography.css` have to learn to find the
title through it first.

### Visual regression (phase 2+)

Viewports **390 / 768 / 1024 / 1440 / 1920**: screenshot plus width, alignment and
overflow checks by hand. CI compares markup and computed style per page instead (job `page-golden`).

---

## FAQ - closed requirements

| Question | Answer |
|----------|--------|
| Is Budget the layout reference? | **No.** There is no reference page. Budget is an offender; the rules are the contract. |
| Must every page use `page-layout.ts`? | Every page behind the app shell must declare a mode. Deep helper migration follows page by page; the three pending pages are named in the guard. |
| Why still `page-toolbar--narrow`? | Large-Title / wrap CSS and the head seal (`:scope > .page-toolbar__title`) key off direct toolbar children. `narrow` holds the row end with a pseudo-element, so no wrapper is needed and those selectors keep working. A `measured` rail box was tried and removed: it put the title one level down. |
| Why `--layout-*` and `--content-max-width-narrow`? | `--layout-*` is the contract; narrow is a one-cycle alias. |
| Can extensions invent width? | **No.** Declare `page.composition` and use helpers / `.app-page--*`. |
| What about shopping / meals / settings / auth? | Documented v1 exceptions - do not force composition modes yet. |
| How do I review a layout change visually? | Open `/birthdays` at 1920px: list and detail column side by side, the header actions on the page's edge. |

---

## Migration checklist

| Wave | Mode | Modules | Status |
|------|------|---------|-------------------|
| Reference | `reading` | **birthdays** | **Done (helpers + CSS)** |
| A | `reading` | contacts, pantry, recipes | Mode declared |
| A' | `reading` -> `dashboard` + columns | rewards, waste, housekeeping | Moved on 2026-10-05: one outer edge per module, lists on the reading measure inside `.page-columns`, a side column from the split threshold (DESIGN.md, "Die Breitenregel") |
| B | `data` -> `reading` | inventory | Moved to `reading` on 2026-09-26 when the width rule retired the 960px measure for core pages (DESIGN.md, "Die Breitenregel"); wired to `list-detail` since (PAGE-017). Since 2026-10-07 the list column holds every item grouped by category, with the categories as filter chips above it (`#inventory-filters`, outside the redrawn `#inventory-list`); the category overview as a level of its own is gone, the detail column is there from the start |
| B' | `full` | schedule, documents | Mode declared. Both were `data` until the seventh review round: their headers run full width (no `--narrow`), so the 960px measure was visible only on the primitives that happen to consume it - the KPI band of the schedule statistics ended at 960 while the filter card and the result cards beside it did not. `full` sets the measure to 100% and caps nothing, which is what these pages looked like before this PR. PAGE-016 keeps it that way: a measured mode needs a narrow header, or nothing on the page may consume the measure |
| C | budget family | budget + stats/plans | Mode declared (`reading`); stats and plans are tab panels inside the Budget page and inherit its measure. A per-tab mode (reports as `dashboard`) also means switching the shared header per tab - an open design decision, not done here |
| C' | `full` / `split` | subscriptions (`full`), split-expenses (`split`) | Mode declared; content not on a measure yet (analytics grid / two-column layout own their width) |
| D | `dashboard` / `full` | calendar, tasks, notes, health, dashboard | Mode declared |

After v1, every layout question becomes: *which composition mode, and which contract clause is violated?*
