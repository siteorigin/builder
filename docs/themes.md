# Themes

A theme is a coherent set of starting points: its components, and the content built from them. The app ships with no
theme. Every first-party theme SiteOrigin offers, Foundation included, is authored in the public
[`siteorigin/studio-themes`](https://github.com/siteorigin/studio-themes) repository, which publishes it to the signed
theme catalogue (#4976, "The theme catalogue index" below), and the app downloads it from there when someone chooses
it ("Installed themes"). A `.sopack` file can also be installed by hand.

The two repositories pin in one direction only. studio-themes pins this repository as its `studio/` submodule and
builds, checks and signs its releases and the catalogue index with this repository's code, so a change to this repository that a theme
needs lands here first. This repository never pins studio-themes, so neither pin waits on the other, and nothing here
needs studio-themes to build, test or ship (CONTRIBUTING.md, "Theme releases", says why).

The releases committed here, those `BUNDLED_PACKS` in `src/catalogue/pack.ts` declares, are for development and tests
only, and never packaged: Foundation in `resources/packs/`, the release studio-themes published, signed, and its
development fixture `foundation-alt` in `resources/packs-dev/`, built here. `npm run build:packs -- --release-dir=<dir>`
puts them in place, `npm run build:packs` checks them, and `resources/packs.lock.json` pins them; the lock's
`builderThemesCommit` records the studio-themes commit they were taken from, and is not a pin.

## What a theme ships

`ThemePack` (`src/catalogue/pack.ts`) extends `ThemeContent` (`src/catalogue/content.ts`):

| Content            | What it is                                                                                       | Where people meet it                                                 |
| ------------------ | ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------- |
| Components         | Svelte 5 components with manifests, copied into a project when placed                            | Insert                                                               |
| Page layouts       | A whole page of sections, filled with sample copy                                                | Pages → Add page → Starts with; `page.create` `layoutId`             |
| Patterns           | One or a few sections arranged and filled for a purpose                                          | Insert → Patterns; `pattern.insert`                                  |
| Site kits          | A complete website: pages, shared header and footer, collections with entries, a style variation | New project                                                          |
| Style variations   | A partial set of token values: another look for the same design                                  | Site styles; `theme.applyVariation`                                  |
| Collection layouts | Entry and archive layouts for collections                                                        | New collections (`defaults.entryLayout`)                             |
| Media              | Sample pictures with their licenses                                                              | Placed by kits, layouts and patterns when sample pictures are wanted |

Content names components by their ID in the theme (`componentId`), stores only the values it changes, and refers to
what exists only once it is placed through placeholders: `@page:<key>`, `@media:<id>`, `@collection:<key>`,
`{siteName}`, `{pageTitle}`. `src/engine/theme-content.ts` places it (`placeTree`), `src/pipeline/site-kits.ts` makes a
site from a kit, and the loader (`src/main/packs/loader.ts`, `checkContent`) refuses content that names anything the
pack lacks. Placed content is ordinary project content, with no link back to the theme.

### Site types

Every site kit says which kinds of site it is for with `siteTypes`, one or more IDs from one list shared by every
theme, `SITE_TYPES` in `src/catalogue/content.ts`, so New project and the catalogue can show kits from any theme by
the kind of site someone is making. A kit's `tags` stay its author's own words, for search; a filter never reads them.

| ID            | Label                         |
| ------------- | ----------------------------- |
| `business`    | Business and services         |
| `portfolio`   | Portfolio and creative work   |
| `publication` | Blog and publication          |
| `hospitality` | Restaurants, cafés and venues |
| `shop`        | Shop                          |
| `community`   | Community and nonprofit       |
| `personal`    | Personal                      |
| `product`     | Product and app               |
| `other`       | Other                         |

A kit for an architect's studio that also keeps a journal names `siteTypes: ['portfolio', 'publication']`. Each
label is the editor message `welcome.siteType.<id>` (`src/shared/i18n/catalogs/`), translated into every editor
language, and the English catalog fails the type check while any ID lacks one. The pack format refuses an ID outside
the list, an empty list, and an ID named twice. A theme SiteOrigin Studio offers names at least one for every kit:
`packKitProblems` in `src/main/packs/build.ts`, which `npm run build:packs` refuses a release on, and which
studio-themes' release checks read through its `studio/` submodule. `startersFor` (`src/catalogue/starter-options.ts`) carries each kit's
site types and tags to New project. A kind of site is added to the list here, with its label in every language,
before any theme names it.

## Mixing themes, switching and redesigning

- Any installed theme's patterns, layouts and components can be placed in any project: `installComponent` takes the
  pack ID, and each component reads the site's tokens. Components outside the site's theme keep their own updates.
- A site switches theme in place (`theme.apply`) only between themes of one `switchFamily` (Foundation and
  foundation-alt), which implement the same component contracts.
- Site styles → Change theme lists every installed theme and every one the theme catalogue offers (#4992,
  `src/renderer/src/lib/theme-picker.ts`). `switchFamily` is only a hint there: a theme of the site's family offers
  Switch theme once the project's session has checked the switch against the site (`project.checkThemeSwitch`, the
  switch's own checks with nothing saved). Any other theme, or one the check refuses, is a different design: Create a
  redesigned copy starts a new project from one of its site kits, carrying the site's details, collections and
  entries, and library over (`src/engine/redesign.ts`), and leaves the old project as it is. A catalogue theme is
  downloaded in the picker first (`installCatalogueChoice`), then offered as either.
- A theme the site can switch to is shown on the site's own pages first (#6763): Preview on your pages, the picker's
  primary action, opens the same side-by-side comparison as a theme update (`ThemeCompare` in
  `src/renderer/src/panels/health/ThemeReleaseCompare.tsx`), one page at a time at a desktop's or a phone's width, with
  the site's words, pictures and changed styles, labelled Now and If you switch. Main makes both pages from one revision,
  the switch applied to a copy in memory (`prepareThemeReleasePages` with a `theme.apply`), so nothing of the project
  changes until Switch to the theme is pressed; Keep closes it with the picker as it was. A page found to break in the
  other theme holds the switch, there and in the picker, until that page is compared again at that width and works. The
  picker's own Switch theme stays beside it for when the preview isn't running.

## The theme contract

Every theme defines the core tokens (`CORE_TOKEN_IDS` in `src/catalogue/pack.ts`) and styles the core base classes
(`so-btn*`, `so-section`, `so-surface`, `so-rich*`, `so-link`, `so-form*`, `so-visually-hidden`, …), so a theme's
component may sit on a site of any theme. How it reads CSS variables is one rule, `tokenReadProblems` in
`src/catalogue/token-reads.ts`, held the same way by `npm run build:packs` (and its `--committed` check), by placing a
theme's component on any site, and by studio-themes through its pinned `studio/` submodule:

- A core token, a variable the component sets itself (`--so-gap: 1rem`, `style:--so-gap`) and one the generated site
  sets (a button's colours, the header offset: `RUNTIME_VARS`) are read without a fallback.
- Every other `--so-…` variable is read with a fallback, its own theme's extra tokens and base stylesheet variables
  included: `var(--so-color-sparkle, var(--so-color-brand))` draws the sparkle colour where the site's theme has one
  and the brand colour where it doesn't. A `var()` inside a fallback is held to the same rule.
- A misspelt core token is refused with or without a fallback: a name one slip from a core token's (a character added,
  dropped, changed, or swapped with its neighbour), such as `--so-color-brnd` or `--so-color-barnd`. A step of a scale
  is no slip: a name that differs from a core token's only by a digit or a size step (`--so-text-h4`, `--so-space-4xl`,
  `--so-space-3xs`) is another theme's token. So an extra token is never named one slip from a core token
  (`color.brands`).

A project's own component sits on its site alone: it may also read the tokens the site's theme and the project define
without a fallback. Only a slip of a core token is refused behind a fallback there too: a name one slip from the site's
extra token may be another theme's (`color.highlights` beside `color.highlight`).

Every generated site carries the runtime helpers beside its components, in `src/lib/siteorigin/runtime/`, as
ordinary site source (`libraryFiles` in `src/generator/index.ts`): `Link.svelte`, `Image.svelte`, `RichText.svelte`,
`Icon.svelte`, `Table.svelte` and the rest. A component imports them as `../runtime/Table.svelte`.

`Table.svelte` draws a `table` property: `<Table table={timetable} caption="Weekly workshops" rowHeaders />`. It
gives column and row headers their scopes, scrolls a wide table inside a keyboard-reachable region named by its
`caption`, else its `label` (the section's heading, say), else the visitor text `tableRegion`, pins the row headings
(`rowHeaders`, in a table of more than one column) while the rest scrolls, aligns columns to their logical side, keeps figures in their own order on a right-to-left
page, draws links through `Link.svelte` and lays the table out for print. A row the author marked as a group heading
(`groupColumnId`, a region or a year over the rows below it) opens its own `<tbody>`, its words one
`<th scope="rowgroup">` across every column, styled through `groupHeadClass` as the other parts are through
`tableClass`, `columnHeadClass`, `rowHeadClass` and `cellClass`. It takes the table as the component
receives it, `ResolvedTableValue` in `src/shared/types.ts`: each cell's links resolved to
`{ href, newTab?, rel?, download? }`, and a link whose target is gone dropped, leaving its words. The stored value,
`TableValue` (a property's `default` in `pack.json`), holds links as `{ type, target }`, which the table shows as plain
words: pass what the component's props give it, never the default from its manifest. `class` goes on the region, and
`--so-table-pin-fill` and `--so-table-pin-text` colour the pinned headings on a section of another tone.

## What a section declares about its code

A theme's sections are Svelte code, so nothing in a definition shows what the code does with a property: a heading
may be shown as words, or used as an accessible name, an ID or a test. Where a SiteOrigin Studio feature needs to know, the
section declares it in its manifest (`component.json`, authored in studio-themes), and SiteOrigin Studio reads it in three
steps, the same for every first-party theme (a release committed here, or one installed with SiteOrigin's signature,
#4984):

1. **Declared** beside `properties`, by property ID, and as `list.field` for a field of a list's items. The loader
   refuses a release whose declaration names what the section doesn't have; each declaration's check is listed in
   `SECTION_DECLARATIONS` in `src/main/packs/loader.ts`.
2. **Checked against the shipped source.** A unit test reads every bundled release's Svelte and fails on a declaration
   the markup doesn't bear out, and on one it leaves out. A use the check refuses that someone has read and accepted
   is listed in the test, for that release only.
3. **Consumed only from an exact match.** The declaration counts only on a definition that is exactly one a
   first-party release ships (`bundledCopyFields` and `bundledClippedPictures` in `src/engine/shipped-copy.ts`), or for
   what a section shows visitors (`paint`, and the words below), that definition with only its editor markers taken
   out, as a publication carries it (`bundledRendering`, `bundledPaint`); and it is read from the loaded release's own
   copy, looked up in the release the definition's provenance names, never another theme's with the same component ID.
   Never on a copy made unique, an unsigned installed release, a development build, a definition whose code or
   properties the project changed, or a project's own code, whatever it declares. A signature alone grants nothing.

### Copy a live session's Copy Editor may change

`copyFields` lists the copy a client in a live session may reword as the site's Copy Editor:

```json
"copyFields": ["eyebrow", "heading", "lead", "items.question", "items.answer"]
```

- Each path names a top-level text, rich text or image property, or a text, rich text or image field of a list that
  stores its own items. Rich text must reach the code as blocks (`"codeForm": "blocks"`). A list filled from a
  collection, an object's field, a whole list, a link, a choice or any other type can't be named, and the loader
  (`copyFieldsProblems` in `src/shared/copy-fields.ts`) refuses a release that names one. Only a code component
  declares it; a managed design marks a property `copyEditable` instead.
- The markup shows each one only as words (of a text element, or of a link whose destination is another property), an
  `SoImage` picture or `SoRichText` text, and otherwise only tests it with `has()`. Never a heading level, an
  attribute, a list's rows, a setting, words inside an element with an ID or one that acts, or a value worked out from
  it. `tests/unit/shipped-copy.test.ts` holds every declared path to that (`tests/unit/fixtures/svelte-copy-uses.ts`)
  and fails on copy the markup shows that the list leaves out, so a release declares all of its copy.
- The host works out the grant (`copyEditableProps` in `src/engine/copy-editor.ts`) and sends it to its guests, who
  are never sent the code, and checks every edit a guest makes against it again.

Foundation's sections declare exactly what SiteOrigin Studio listed by hand before; the test holds both of its releases to
that list (`tests/unit/fixtures/foundation-copy.ts`), so changing a Foundation section's copy is a decision made in
both repositories.

### What a section's Markdown copy reads

`outline` is what a section shows, as the site's Markdown copies (`llms-full.txt` and each page's `.md`) read it: the
words it shows, in the markup's order, inside the elements that make them headings, lists, list items, quotes and
links, with the conditions that decide whether they show.

```json
"outline": {
  "root": { "kind": "element", "id": "root", "tag": "section", "children": [
    { "kind": "text", "id": "heading", "tag": { "$prop": "headingLevel" }, "text": { "$prop": "heading" }, "when": { "$prop": "heading" } },
    { "kind": "repeat", "id": "md-items", "list": "items", "children": [
      { "kind": "element", "id": "item", "tag": "details", "children": [
        { "kind": "text", "id": "question", "tag": "span", "text": { "$item": "question" } },
        { "kind": "rich", "id": "answer", "text": { "$item": "answer" } }
      ] }
    ] }
  ] }
}
```

- Nodes are `element` (`tag`, `children`, and a whole-card `link` or `action`), `text` (a text `tag`, or the choice
  property that sets one, and its words: a binding, or a few words of its own), `rich` (rich text the markup shows
  through `SoRichText`), `link` (`link`, `label`, `appearance`) and `repeat` (once per item of the `list` property,
  read with `{ "$item": "field" }`, never one inside another) and `slot` (where the markup renders one of the section's
  declared slots, such as `{@render slot_supplement?.()}`: `{ "kind": "slot", "id": "supporting-block", "slot":
"supplement" }`, read as what the placement puts there, and nothing while it puts nothing). `when` and `unless` take a binding, as
  `{#if has(x)}` renders it. Bindings are `{ "$prop": "name" }`, `{ "$prop": "object", "field": "name" }` and `{ "$item": "name" }`.
- An element takes the ID of the part the markup styles on it, so a placement that hides that part at every size
  hides its words in the Markdown too. Other nodes' IDs are free, and unique.
- Flags say what the markup does that a managed node cannot: `itemHeading` on an item's title the markup renders one
  level below the section's heading; `headingInMarkdownOnly` on words the Markdown reads as a heading though the markup
  doesn't make one (a step's title on a button); `shownWhenChosen` on an element in a repeat that the page keeps but
  hides until a visitor chooses its item (a tab's panel). `"buttonsOnly": true` beside `root` marks an outline of a
  section's buttons alone, for one the Markdown copies write another way (Foundation's plan comparison, a table).
- Only a code section without a table it shows in full (its rows are written from the property, #3443) declares one.
  A section with slots places each of them with one `slot` node, outside any repeat, where its markup renders it. The
  loader (`outlineProblems` in `src/shared/section-outline.ts`) refuses a release whose outline names an unknown node
  kind, key, tag, appearance, property or item field, binds words, rich text, a destination or a click to a property
  of another type, reads an item outside a repeat, places a slot the section doesn't declare, leaves one out, or places
  one twice or inside a repeat, or is larger than an outline needs. Leave out styles, pictures, icons, controls (tabs, toggles, filters) and
  decoration (a window frame's title, a speaker's initials).
- `tests/unit/shipped-outlines.test.ts` holds every bundled release's outlines to its markup: every word the markup
  marks for the canvas (`data-so-text`) is in its outline, in order, inside the same parts, read as the markup makes it
  (a heading, an item of a list, a quote, a link and where it goes), each slot it renders is placed in the same order
  and inside the same parts (and every slot an outline places, one of its buttons alone included, is rendered once,
  outside every `{#each}` and snippet), and nothing else is, except what is listed there
  for that release with a reason: decoration left out, unmarked words shown, and words read otherwise. A section with
  no outline needs a reason listed there too.
- The Markdown copies and the page's heading outline (its review in Project health included) read every first-party
  theme's outlines (`bundledOutline` in `src/generator/shipped-outlines.ts`). Find and Replace, the site's search and
  Project health's other checks read the marked text itself instead, with `shownWhen` (below), and read outlines only
  for Foundation's sections.

### Words Find and Replace and Project health read

Find and Replace, the site's search and Project health (its sample copy and buttons without a destination) read a
bundled section's words from the text its markup marks for typing over on the canvas (`data-so-text`): a property, an
object's field (`featured.title`) or a list item's field (`items.title`). A marked path is read as shown whenever it
has words, with two exceptions:

- A marked label beside a link of its own (`primaryLabel` beside `primaryLink`, `linkLabel` beside `link`) is a
  button's words: they are not on the page while the link goes nowhere, and Project health reports the button. Such a
  label is marked only on the runtime's `<SoLink>`, shown as a button (`primary`, `secondary`, `text` or `light`), with
  the placement's own link property as its destination, never renamed or worked out again; and a button's words are
  always the label beside the link it shows.
- `shownWhen` declares text the markup shows only in some states, by marked path:

  ```json
  "shownWhen": {
    "frameTitle": { "variant": { "frame": ["window"] } },
    "initials": { "lacks": ["portrait"] },
    "items.name": { "parts": [["item", "name"]] },
    "linkLabel": { "has": ["link"] }
  }
  ```

  Each set of conditions must all hold: `variant` the options it shows on, by axis; `has` and `lacks` values that must
  or must not show (the runtime's `has()`); `parts` the part paths it sits in, which hide it when the placement hides
  them at every size. A list of sets is alternatives. A list item's field is named in the marked text's own list and
  read on the same item. The loader (`shownWhenProblems` in `src/shared/shown-when.ts`) refuses a path the markup can't
  mark, or a variant, option, part or value the section doesn't have.

`tests/unit/bundled-theme-content.test.ts` holds every bundled release but Foundation's to this
(`tests/unit/fixtures/svelte-marked-text.ts`). Each place the markup shows a marked path is one set of conditions: the
values it tests with `has()` (with or without `!`) and the variant options it compares, through `{:else}` branches,
`$derived` values and `{@const}`s, leaving out what only follows from the text having words (the text itself, the
list it is an item of, an `||` with either among its parts). The declared sets must be exactly those. Text shown
somewhere under none of them declares no conditions. A button may show only under conditions a declaration can say,
and declares every part it sits in (its own last), so Project health never reports a button the site would not try to
show. Other conditions on plain text (a value worked out in the code, another list's item) can't be declared; the text
is then read as shown whenever it has words, as Foundation's are.

Foundation's sections are read by tables in SiteOrigin Studio instead (`FOUNDATION_OBJECT_TEXT` and `FOUNDATION_GATES` in
`src/generator/checks.ts`, and the designs that stand for their buttons in `src/generator/shipped-outlines.ts`), from
the release's section of the same component ID. Any other bundled theme's section is read only while it renders as
the app ships it, the editor's markers taken out or not (`bundledRendering` in `src/engine/shipped-copy.ts`), so a
published copy is searched as the editor reads it.

### How a section paints its text

`paint` describes how the section's markup and stylesheet colour its own words, for the element contrast check
(`src/pipeline/element-contrast.ts`): without it the check can't tell what is behind a section's text, so a pale part
style on it goes unreported. It is the section's root element, and below it each element on the way to a text it
shows or a slot it renders:

```json
"paint": {
  "tag": "section",
  "classes": ["section", "so-section"],
  "part": "root",
  "rules": {
    "base": { "background": { "token": "color.background" }, "color": { "token": "color.text" } },
    "tone-inverse": { "background": { "token": "color.inverse" }, "color": { "token": "color.on-inverse" } }
  },
  "children": [{ "tag": "div", "classes": ["section__inner"], "part": "container", "slot": "content" }]
}
```

- Each element gives its `tag`, the `classes` its markup always writes (its own first), the `part` whose hook it
  carries, and either `children`, the words it shows (`text`: `{ "prop": "heading", "tagProp": "headingLevel" }`, a
  list item's `{ "field": "title", "itemHeading": true }`, or `"rich": true` for `SoRichText`) or the `slot` it
  renders. `each` names the list an element repeats over.
- `rules` are its stylesheet's rules that colour, fade, size, hide or move it, as Inspector style values (a colour as
  its site style), keyed `base`, or the options they need (`tone-inverse`, `layout-wide+tone-dark`), with `@tablet`,
  `@desktop` or `@phone` for a screen size, in the stylesheet's order: a later rule wins where both apply. Layout,
  spacing, borders, buttons and icons are left out.
- The loader (`paintProblems` in `src/shared/section-paint.ts`) refuses a declaration it can't read: an unknown key, a
  part, property, list field, option or slot the section lacks, a style value the Inspector wouldn't take, words that
  are not plain text (or rich text, with `rich`), a text's tag that is not one of `TEXT_TAGS` (or a `tagProp` whose
  choices aren't), an element with a text style and a size or weight of its own (the check can't tell which shows),
  or a tree too deep or too large. `tests/unit/section-paint.test.ts` holds every declared element to the release's
  markup and every rule to its stylesheet, and fails on an element showing words or a slot under a declared one that
  the declaration leaves out. A text style is a size and a weight of the same token, both written. It reads conditions
  written in `:where()` as classes, each rule as strong as the element's own class and each `>` after the element's
  own parent, and fails on a condition that is anything else (a state such as `:hover`, or a choice of several), on a
  rule by a class an element writes after its own, and on a rule by tag or for every element (rich text's included)
  that colours, sizes or hides what it reaches.
- A section without one is read as code the check can't see into, as before.

Foundation's sections declare exactly what SiteOrigin Studio listed by hand before; the test holds both of its releases to
that list (`tests/unit/fixtures/foundation-paint.ts`), so its findings are unchanged. A refresh that changes a declared
section's markup changes its declaration with it, and updates its entry in that fixture once the source checks pass.

### Pictures in a clipping frame

`clippedPictures` lists the picture parts the markup draws (an `SoImage` carrying the part's hook) directly inside an
element whose stylesheet clips overflow (`hidden` or `clip`) for every size, so the Inspector and the assistant offer
Zoom image on them (`hoverPresetTarget` in `src/engine/hover-presets.ts`):

```json
"clippedPictures": ["featuredImage", "cardImage"]
```

The loader (`clippedPicturesProblems` in `src/shared/hover-presets.ts`) refuses a part the section lacks, or one whose
controls don't take Zoom image. The same test fails when the frame's own class doesn't clip it for every size; when
any rule that may reach the frame (by classes its markup may give it, or by tag), at any size or under any option,
undoes the clip, widens it (`overflow-clip-margin`), resets it (`all`) or takes its box away; when the frame or the
picture is given styles inline, or classes the test can't read; when a rule that may reach the picture (the runtime's
`so-img` classes included) positions it `absolute` or `fixed`; or when the part's hook is used anywhere but an
`SoImage`'s class list, where the test can't follow it.

### Make it my own

Make it my own (#3478) has the AI rebuild a code section as a managed design the author can edit without Developer mode.
It is offered on a section only when a person has read its code and found that a managed design can reproduce it. The
section says so itself, in `rebuildReview`, so the decision is made in the theme and travels with its release (#6330):

```json
"rebuildReview": { "implementation": "5f0c…64 hex characters…" }
```

`implementation` is the SHA-256 of what was read: the code, and the contract around it (properties, parts, slots,
options and the other declarations), without the theme, the version, the section's name or how it is listed
(`rebuildImplementation` in `src/engine/rebuild-review.ts`). A release that leaves the section as it was keeps its review
under a new version; the first one that changes it ends the offer until someone reads it again. A section that was read
and can't be reproduced says why, as one line that follows its name, and the editor shows it in those words:

```json
"rebuildReview": {
  "implementation": "5f0c…64 hex characters…",
  "refused": "fades its photographs into each other on a timer, which a design of your own can’t do."
}
```

A declaration counts as every other one here does, only on a definition that is exactly one a first-party release on the
computer ships, the loaded one or one kept for the project, and it is that release's word alone (`rebuildRefusal` in
`src/engine/theme-rebuild.ts`). A theme's name, a component ID or a declaration copied onto other code grants nothing.
Some sections are refused whatever they declare, for what their definition says they are (`rebuildExclusion`): the shared
header and footer, store components, forms, blocks used inside sections, lists of the site's pages or posts, and media
players. A section with no declaration is refused as not checked.

To submit a section, in studio-themes:

1. **Read its code against what a managed design can do.** A design has elements, text, pictures, links, icons, lists
   shown by a repeat, options, styles for each size and state, UI state (tabs, steps, a switch, a disclosure) and
   Foundation's blocks for a table, a map or an embed. It has no script. Look for `onMount`, `$effect`, timers, observers,
   measuring, scroll or pointer handlers, a search, data for search engines, and anything worked out from a list's items
   (grouping, sorting, totals, categories). If visitors would miss any of it, the section is `refused`, with what they
   would miss. Read every option: one that rotates pictures refuses the section, since the author may choose it.
2. **Print its declaration** from the theme's build output, with a checkout of this repository:

   ```sh
   npm run check:rebuild -- ../studio-themes/dist/packs/<id> hero.split
   ```

   Paste the line into the section's `component.json`, adding `refused` where it applies, and build the theme again. With
   no section named, the command lists every one: offered, refused, changed since it was reviewed, not reviewed, or never
   offered. A shared Svelte file or a common layout is not needed: each section is read as it is.

3. **Try it.** A development build is never first-party, so the editor doesn't offer it there, whatever it declares. Have
   the pull request's reviewer read the section too, and after the release is out, make the section one's own once with
   Developer mode off and compare the two at phone and desktop widths.

The loader refuses a malformed declaration, or one on a section with `dependencies`, whose code the hash doesn't read
(`rebuildReviewProblems`). One whose code moved on still loads, since the
theme works, but `check:rebuild` ends with an error, `npm run pack:sopack` won't package the release, and neither
`npm run build:packs` nor `tests/unit/committed-packs.test.ts` accepts it here. Change a reviewed section, and its
declaration is read and printed again in the same change.

Foundation 0.5.0, and the two releases committed here, were reviewed before a section could say so. Their decisions are
listed in `src/engine/theme-rebuild.ts` for those releases alone, by digest. The next Foundation release declares its own,
or Make it my own ends with it; those lists go once the catalogue and this checkout have it.

## Canvas handles on a section's parts

A part's `styleControls` (in `component.json`) are the styles the Inspector offers on it, and they also decide which
handles the canvas draws on it when it is picked (`handlesTarget` in `src/renderer/src/lib/spacing-drag.ts`). The
section's code lays its parts out, so a part gets a handle only for a style it lists, the placed section itself
included (its `root` part, measured on its code's root element):

- `paddingBlock`: the top and bottom padding, both moved together; `paddingInline`: the left and right.
- `paddingBlockStart`, `paddingBlockEnd`, `paddingInlineStart`, `paddingInlineEnd`: that one side's padding. Inline
  start is the left side of a left-to-right page and the right side of a right-to-left one.
- `marginBlockStart`, `marginBlockEnd`: the space above or below.
- `gap`: both gaps between what the part holds, where it lays them out as a flex or grid box; `rowGap`, `columnGap`:
  that one gap.
- `width`, `maxWidth`, `height`, `minHeight`, `aspectRatio`: its size by the edges that move, and a picture's by its
  corner.
- `columnStart`, `columnSpan`, `rowSpan`: its edges on its grid's tracks.

A part that lists none of these has no handles, and the canvas never measures it. Column sizes (`gridTemplate`,
`columns`) have no divider on a part, whatever it lists: they are the code's (a `split` handle, below, is how a section
offers one). A side margin (`marginInline` and its sides) has no handle on any box.

A handle follows the pointer however the box answers: a box centred top to bottom grows from both edges until it is the
tallest of a row that grows with it, and from its top alone after; a box as wide as what it holds (a button) grows with
its side padding, so that padding's grip goes with the edge that moves.

Each handle writes the styles it is named for (a corner its width and its height or shape, a start edge its start and
span), at the size being edited, as one edit to the placement's styles for the part, which one Undo takes back. Where
the placement already has a value that would win at the size shown (one for that size under All sizes, a side of its
own over a pair, Custom CSS, a card's own for a change to every card), the handle is not drawn, as on any element. A
placement's styles for a part are written `!important`, so the section's own rules for it are where a drag starts and
never beat it, unless one is `!important` too: a part whose spacing the code sets `!important` should not declare it.

## Part variables

A proportion only the section understands (how many of the grid's twelve columns its copy takes beside its picture, how
far a picture overlaps the panel beside it) is a CSS custom property its own stylesheet reads, declared on the part that
sets it, under `variables` (`src/shared/part-variables.ts`), keyed by a stable ID:

```json
"container": {
  "nodeId": "container", "label": "Container", "styleControls": ["maxWidth", "gap"],
  "variables": {
    "copyShare": {
      "css": "--hero-split",
      "kind": "number", "label": "Copy width", "description": "Columns of twelve the copy takes from desktop up.",
      "min": 3, "max": 9, "step": 1, "default": 5,
      "presets": [{ "value": 4, "label": "Wide picture" }, { "value": 6, "label": "Even" }]
    }
  }
}
```

- The ID names what the value means in this component (`copyShare`, `headingShare`, `pictureShare`): a lower-case
  letter, then up to 47 letters and digits. It is what a placement saves, what Paste style and a section swap match, and
  the assistant's name for it, so keep it from release to release. One ID is declared on one part only, and a part
  declares at most 8.
- `css` is the custom property the stylesheet reads: `--`, a lower-case letter, then up to 47 lower-case letters, digits
  and hyphens, never `--so-` (the theme contract's). No two of the section's variables share one. It may change between
  releases without touching what placements saved.
- `kind` is `"number"`. `min` is below `max`; `step` (1 when left out) is above 0; `default` is one of its values: within
  the bounds and `min` plus a whole number of steps. `label` (up to 60 characters) is required, `description` (up to 300)
  is not: say what the number is a share of, which the assistant reads. `presets` (at most 12) are values it takes, once
  each, each with a label.
- A variable is not listed in `styleControls`.
- `variants` (optional) names the variant options it belongs to, by axis, where only some of the section's layouts read
  it (#5625): see [Variables and handles by layout](#variables-and-handles-by-layout).
- Only a code component declares variables. Its `<style>` must set each one's `css` to its `default` on the part's own
  class (`.hero__inner { --hero-split: 5; }`) and read it with `var(--hero-split)`; the loader refuses a release whose
  code does either only in a comment or quoted text, or not at all. Never rely on a `var()` fallback alone: custom
  properties inherit, so a copy of the same section placed inside another (in a slot) would take the outer placement's
  value instead of its own default, while its Inspector and divider showed the default. A placement's value is written on
  the same part, `!important`, so it wins over the default there.

A placement sets a variable like any style of the part, by size (container widths included), in its overrides for the
part under `var:` and its ID (`overrides.container.desktop["var:copyShare"] = 6`, or one card's in `itemOverrides` for a
part repeated per item), and the stylesheet writes it into the part's override class under its CSS name
(`--hero-split: 6`, `!important` like the rest); live previews do the same. SiteOrigin Studio never writes layout for it: the
section's CSS turns the number into columns. The Inspector shows each one in the part's Layout group as a slider and a
number, with its presets as quick choices; Reset clears it with the part's other styles. The assistant reads each part's
variables (`inspect_component`, the selected element, with their descriptions) and sets them with its style tools as the
property `var:<id>`, on a placed section or one nested in a design it builds. A value is refused when it is off the
bounds or steps, set in a state (hover, focus), or on a part that does not declare it.

A value means something only on its own component: Paste style carries it only onto the same part of a placement of the
same component (its `componentId`) whose part declares the same ID and takes the value, and a section swap carries it
only the same way, listing each one it leaves behind in its preview. A switch to another family keeps what was saved; a
value the new declaration does not take (or an ID it no longer declares) is not written into the page, and Project health
reports it so it can be cleared. A theme component update never drops one that way (#6328): a component whose newer
version would stop writing a value a placement sets now, on a part or on one item of it (an ID it no longer declares, or
bounds or steps that no longer take the value), stays on its version, and Project health names the page, the part, the
size and the setting holding it. The value is kept as it was set, never moved into the new bounds. A new CSS name, a
wider range, or a variable no placement sets holds nothing back.

## Handles

A section may bind a canvas control to one of its variables, under a top-level `handles` list: a `split` or an `edge`
(below). A `split` is a divider between two parts that sit side by side, which the author drags to share the row between
them:

```json
"handles": [
  { "kind": "split", "label": "Copy and picture", "part": "container", "variable": "copyShare",
    "between": ["content", "figure"], "of": 12, "sizing": "tracks" }
]
```

- `part`, a named part (not `root`, nor one repeated per item of a list), declares the variable `variable` (its ID, not
  its CSS name), whose value is the first part's (`between[0]`'s) number of `of` shares; the second takes the rest. The
  variable steps by 1 from a whole number at least 1, to a whole number at most `of - 1`, and `of` is a whole number from
  2 to 24.
- `sizing` says how the section's CSS turns the value into the two parts' widths, and the divider follows the same rule:
  - `"tracks"`: `part` is a CSS grid, and `between[0]` covers its first `k` tracks from its own side, where
    `k = round(tracks × value / of)` (CSS's `round()`, halves rounding up), kept from 1 to `tracks - 1`, whatever the
    number of tracks. The divider stands on the gap after track `k`, never where either part's box ends (a part held
    narrower by a max width of its own still covers its tracks). A pointer snaps to the grid line nearest it and reads
    back the value that covers as many tracks: the value it had while that is still its line, else the one nearest that
    line's share of `of`.
  - `"space"`: the two share what is left of `part`'s row after the gap between them, `between[0]` taking
    `value / of` of it (`flex: 0 0 calc((100% - gap) * value / of)`, say). The divider stands in the middle of the gap.
- `between` names two different parts, neither `root`, both shown once or both repeated for each item of the same list
  (`list`), and neither declaring `columnSpan` or `columnStart`, which would fight the split over the same columns.
  For two repeated parts (a picture beside its copy in each row of alternating features), `part` is still shown once,
  usually the list's own (`rows`), so every row takes the same share; `tracks` and `space` then read the box that lays
  out each row's two parts (their shared parent, `.alternating__row` say) rather than `part`. Give both parts their item
  class (`so_oi?.[item.id]?.copy`): the divider pairs them in one row by it. A computed list (one with `feed`, its
  rows worked out from a collection's entries) gives its rows no item classes, so a split between its repeated parts
  draws no divider.
- `label` (up to 60 characters) is required. A variable is bound by one handle at most, and a section has at most 8.
- `variants` (optional) names the variant options it belongs to, by axis, beside its variable's own (below).

The divider shows while the placement or any part a handle names is selected, wherever the two parts sit side by side on
the page (overlapping down it and not across it); it can be taken anywhere along the taller part's height, its grip drawn
at the middle. A split between two repeated parts is offered with the placement, `part`, or any part repeated for that list selected,
and is drawn in one row: with a part of that list selected, in the row it is in, and otherwise in the first row that
shows both. Its takeover check reads the two parts and the box laying out the row (where it is a part), not `part`'s own
columns. A row whose two are stacked, or that hides one, draws none; a row
whose own styles lay out what the split drives draws none either, while the others still do. Dragging it moves every row
together, and its readout says so ("Copy 5 and Picture 7, for every row"). It is not drawn where the placement's own styles or Custom CSS lay out what the split drives at the size
shown (`part`'s columns, a part's place on them, or for `space` a part's own width), nor where another value would win at
the size shown. A first part shown on the right (a right-to-left page, a layout that puts it second) is read from its own
side. The page shows each value as it goes, the readout names each part's share in the order they stand on the page
("Picture 7 and Copy 5") and the preset it is, and letting go saves one edit at the size being edited, as the other handles
do. A gutter a split stands in offers no gap handle of its own. Focused, the arrow keys move it a value, Home and End to
the lowest and highest it reaches, Enter saves and Escape puts it back.

An `edge` is one side of a part's box, which the author drags across to set a single measure: how far a panel rises
over a photograph, how deep a stepped picture sits, how far a pasted photo reaches past its sheet, how wide a rail is.

```json
"handles": [
  { "kind": "edge", "label": "Panel overlap", "part": "content", "variable": "panelOverlap", "edge": "top", "grows": "up" },
  { "kind": "edge", "label": "Rail width", "part": "container", "variable": "railWidth", "edgePart": "rail",
    "edge": "right", "grows": "right" }
]
```

- `part`, a named part (not `root`, nor one repeated per item of a list), declares the variable `variable` (its ID). Any
  variable it declares will do: its own `min`, `max`, `step` and presets are what the handle takes.
- `edge` is the side dragged (`"top"`, `"bottom"`, `"left"` or `"right"`), of `edgePart` where it names another part
  (a rail whose width the row's columns set, say), else of `part` itself. `edgePart` follows the same rules as `part`.
- `grows` says which way across that side a drag makes the value larger: `"up"` or `"down"` for the top or bottom,
  `"left"` or `"right"` for the left or right. Left and right are as a left-to-right page shows them; on a part whose
  text runs right to left both are mirrored.
- `label` (up to 60 characters) is required. A variable is bound by one handle of either kind at most.

The section's CSS may turn the value into the side's place however it likes (`calc(var(--panel-overlap) * -1 *
var(--so-space-m))`, a `max()`, a `round()`), so the canvas never works out where a value puts the side: the page tries
values and measures where it lands, without showing them, and the handle follows that. The side must move one way as
the value grows, never back: a side that stops (a bound in the CSS) is fine, and a drag past it keeps the value where it
stopped, but one that turns back may leave a drag short of where the pointer is. A side something scales, rotates or
zooms is not drawn: rotate a picture inside the part, not the part itself. Never set the variable `!important` in the
section's own CSS: the placement's value would lose to it, so the handle is not drawn.

The handle is drawn on the side while the placement or a part it names is selected, a third of the way along it, or as
near as leaves the part's own handles (padding at the middle of each side, width and corners) reachable; where the side
has no room, it is not drawn. Nor is it drawn where another value would win at the size shown, where no value it
takes moves the side at all (the placement's own styles, Custom CSS or the section's pin it), or where the page shows
the side elsewhere than the placement's value puts it (Custom CSS gives the variable another value). The page shows each value as it goes, the readout gives the value with its label and
preset ("Panel overlap 3, Deep"), and letting go saves one edit at the size being edited. Focused, the arrow keys across
the side step it by the variable's step (Page Up and Page Down by three), Home and End go to its ends, Enter saves and
Escape puts it back.

## Variables and handles by layout

A section whose layouts read a variable, or divide parts, differently says which layouts each belongs to (#5625). A part
variable and a handle may each name, under `variants`, the options of one or more of the section's variant axes:

```json
"variables": {
  "copyShare": { "css": "--hero-split", "kind": "number", "label": "Copy width", "min": 3, "max": 9, "default": 5,
                 "variants": { "layout": ["split", "splitReverse"] } },
  "copyShareWide": { "css": "--hero-split-wide", "kind": "number", "label": "Copy width", "min": 2, "max": 10, "default": 7,
                     "variants": { "layout": ["wide"] } }
}
```

- It holds on a placement where, on every axis it names, the placement shows one of the options listed: its own choice
  where that is one of the axis's options, else the axis default. Where the editor can't know the option (the axis is
  bound to a property or a UI state, or a placement still names an option the section no longer has, for which the
  site passes nothing and the code's own fallback shows), it holds only if every option of the axis is listed.
- A variable is offered in the Inspector and to the assistant only where it holds. A handle is drawn only where its own
  `variants` and its variable's both hold; the two must share an option on every axis both name.
- What a placement saved for a variable stays while the placement shows other options, and is there again when it
  switches back. It is still written into the page (the layout's CSS decides whether it reads it), Paste style and a
  section swap carry it as before, and Project health doesn't report it.
- Two layouts that share a part but rest at another proportion, or divide other parts, declare a variable and a handle
  each, under different IDs and CSS names. Options listed together share one value and one default.
- `variants` maps each axis to a list of its option IDs, each once. The loader refuses a release, and a package import
  refuses a component, whose `variants` names an axis or an option the section does not have; a variant option can't be
  removed from a project's component while a variable or handle belongs to it, and Project health reports a project
  component whose declaration names one all the same (a hand edit), which no placement is then offered while what
  placements saved for it is kept. Without `variants` (or with `{}`), a variable or handle belongs to every layout.

## Layout controls on a project's own component

A code component of the project's own declares the same variables and handles without being a theme (#6333), in Developer
mode. The Layout tab of its code editor lists them and adds, changes and removes each, and the assistant does the same
with two operations: `component.setPartVariable` (one variable with, optionally, the handle bound to it) and
`component.removePartVariable`. A theme's component stays read only: its declarations come with its release.

- The declarations, bounds and `variants` are held to the rules above. A save is also refused when the component's code
  does not set and read the variable's `css`, or does not show a part the variable or its handle names, and later code
  that stops doing so is refused while the control is declared.
- A variable keeps its ID and its part. To move it, remove it and declare it on the other part.
- A change that would take a value a placement set (narrower bounds, another step, the control or its part removed) is
  refused, naming the placements, until it is sent with `clearValues: true`, which puts those values back to the default.
  The Layout tab asks first, and the app asks before an assistant's run clears any. Undo brings the control and the
  values back together.
- The component's CSS does all the layout, stacking on phones included: a split draws its divider only where the two
  parts sit side by side.

## Property rules and conditional defaults

A component's property may say when a placement's Content shows its field, when it must be filled in, and, for a
setting, the default it starts on, each by another property's value or a variant axis's option (#4531,
`src/shared/prop-rules.ts`):

```json
"image": {
  "type": "image", "label": "Image",
  "rules": [
    { "effect": "show", "when": { "axis": "layout", "equals": "split" } },
    { "effect": "required", "when": { "axis": "layout", "equals": "split" } }
  ]
},
"imageSide": {
  "type": "enum", "label": "Image side", "default": "left", "options": [...],
  "conditionalDefaults": [{ "when": { "axis": "layout", "equals": "split" }, "value": "right" }]
}
```

- A condition tests one choice (`enum`) or yes/no (`boolean`) property of the same component, for one of its option
  values or `true`/`false`, or one variant axis, for one of its option IDs. It reads what the placement shows: its own
  value, or the default it shows without one, so conditions can chain; a cycle is refused.
- A field with `show` rules shows only while one of them holds; a `hide` rule that holds leaves it out whatever its
  `show` rules say. A hidden field keeps its value, and the component is still given it. A `required` rule that holds
  makes a shown field required: a variant switch that reveals it empty is reported in Project health, and an edit that
  empties it is refused. A property that is `required` on every placement takes no `show` or `hide` rule.
- `conditionalDefaults` are tried in order, the first that holds giving the default, else `default`. Only a `boolean`,
  `enum` or `number` property has them: settings, never content, so Find and Replace, translations and sample review
  keep reading a theme section's text as its placements hold it. A theme's placement starts without a copy of such a
  setting, so it follows its choices until the author sets one, and Reset brings it back.
- Only a component's own properties have rules, never a list's or an object's fields. Where a condition reads a value
  bound to the design around a nested placement (its own property or UI state), the editor can't know it: the field
  stays shown, a requirement is a warning, and the generated site decides the default as it runs.

The loader refuses a release whose rules name what the component doesn't have (`propRuleProblems`), and so does every
edit to a project's own component.

## Installed themes

A packaged app has no theme of its own: apart from a theme author's development folders ("Development themes"), every
theme it uses is an installed one, and the catalogue is how themes arrive.

- The Themes view lists the themes the catalogue offers among its designs (#5145), searched and filtered locally, and
  installs them from it (#4987, `src/main/packs/install-catalogue.ts`): from a design's preview without starting a site,
  or from its list of themes without site kits. Settings → Themes manages the installed themes (updates, removal,
  withdrawals, theme files and development themes) and opens the Themes view to find more (#5148). New project installs a catalogue theme the same way when a
  project is made from one of its designs, and Site styles → Change theme when the theme is downloaded there
  (`src/renderer/src/lib/catalogue-project.ts`). A site made from a design is made from its theme's newest release: where SiteOrigin's
  release installed is older than the one a current catalogue offers, the gallery shows that newer release (its kits,
  styles and full-length pictures), and making a site updates the theme to it first (`projectThemeChoices`). That needs
  a current catalogue (a saved copy downloads nothing) and SiteOrigin's release in the person's themes folder (the
  app's own and a development folder's are never updated, nor someone else's under the theme's ID); otherwise the
  release installed is shown and made. So is the theme of the project open now, whose release is never replaced under
  it: its preview names the newer release and says to close the project to start from it. Site styles' in-place switch
  to another theme uses the release installed, and an update on its own is App settings' or the Themes view's. Each installed
  release records how it came, `catalog` or `file`, in `.install-origin` beside its files: written by the installer
  after it drops every file the manifest doesn't list, outside the manifest and its signature, and read back as
  `ThemePack.installOrigin`, so Settings says where each theme came from.
- A theme file is the way in by hand. A `.sopack` is a ZIP of one release folder: Settings → Themes → Install a theme
  installs it (`src/main/packs/install-file.ts`), as does New project's Install theme from file… while no theme is
  installed. It is unpacked into a staging folder, loaded as the app loads installed themes, and only then put in
  place.
- A release SiteOrigin signed carries `pack.sig`, an Ed25519 signature over `pack.json` (which lists every file's
  hash). A signed release may bring Svelte code of its own; an unsigned installed release brings data only. Every theme license is one of the
  open component licenses the loader lists. Trusted public keys are in
  `src/main/packs/signing.ts`; the private key stays outside every repository. `npm run pack:sopack` signs and
  packages a built release.
- A release is first-party (`ThemePack.firstParty`, #4981) when it is installed with a valid SiteOrigin signature, or is
  one of the releases committed to this repository that an automated launch from a checkout loads. The code of every first-party release is
  what an unsigned installed release may reuse unchanged: the loader reads the first-party releases before any unsigned
  one, whatever order the folders come in, so an unsigned release never decides what counts as reviewed, and one that
  reuses first-party code gains nothing else. A first-party release's sample pictures are dedicated to the public
  domain (`CC0-1.0`), which the one notice exported sites carry says. A development release is not first-party.
- The IDs in `BUNDLED_PACKS` (Foundation's) belong to SiteOrigin: a signed release installs, reloads and is removed
  under one like any theme, and an unsigned release is refused. Where the app has a release of its own that loads (in an
  automated launch from a checkout, the committed one; a launch a person makes loads none), that release is used, an installed one with its ID is listed among the themes that
  could not be loaded, and installing one from a file is refused.
- **Releases kept for projects (#5350).** A project records the exact release it adopted (`themeLock.theme`, its
  version and manifest digest), and reads that release's content, whatever newer one is installed under its ID. When a
  newer release replaces an installed one, the installer moves the one it replaced to
  `<themes>/.releases/<id>/<digest>/<id>/` instead of deleting it (an update whose replaced release can't be kept
  there is undone, the earlier release put back in its place), and the loader reads every release kept there
  beside the current ones: never listed or offered as a theme, but found by its exact release (`themeRelease`,
  `adoptedRelease` in `src/catalogue/index.ts`) and its files by digest (`readPackFile` in `src/main/packs/files.ts`).
  A kept folder whose `pack.json` isn't the digest its name says, or that holds another theme, is refused. A newer
  release on its own doesn't stand in for the one a project adopted: the project opens read-only, and Project health
  downloads the exact release when the catalogue still offers it, put beside the newer one installed
  (`installPackFile`'s `beside`), or else offers to update the project to the newer release, which rewrites its theme
  lock to that release and reopens it (`missingThemeOffer` and `writeAdoptedThemeLock` in
  `src/main/packs/missing-theme.ts`), never silently. A newer release the catalogue offers in place of
  a missing one updates the project the same way once it is downloaded. The command line and the sync script take the newest installed
  release, as before (`themePinProblem`'s `newer`), and a project's export gives its sync script the release it adopted
  as the project's theme (#5351).
- **First-party features follow the release a section is from (#5352).** A section is read against every first-party
  release of its theme on this computer, loaded or kept (`shippedCandidates` in `src/engine/shipped-copy.ts`), so one
  placed from release N keeps its copy editing, outlines, guest code, `paint` and plain-HTML eligibility after N+1
  installs, its own theme's or one the project mixes sections in from, while N is kept. It still has to be exactly
  what that release ships. Its plain-HTML check is read from that release's own record for its component
  (`sectionRecord` in `src/generator/static-pages.ts`). The theme lock records the release each installed theme
  definition came from (`themeLock.components[id].theme` and `.digest`), and collection keeps those releases like the
  theme's own (`lockPins` in `src/main/packs/kept-releases.ts`). The export's sync file carries the kept releases the
  project's sections are from (`kept`), with only the sections it uses.
- **Projects are made from the release they adopted (#5351).** Everything a project takes from its own theme is read
  from the release it adopted (`siteTheme` and `findSiteTheme` in `src/catalogue/index.ts`), not the newer one
  installed under the ID: the base stylesheet, the token defaults it doesn't override, its fonts (their `@font-face`
  rules, preloads and notice, and the files copied into the project, read by that release's digest:
  `packFileCopies` in `src/generator/tokens.ts`), its motion defaults and contrast pairs, the layout guardrails and
  element contrast checks, the components placed later (`installComponent`) and what Insert, the Components tab and
  the assistant offer from its catalogue. Installing a newer release changes nothing in an existing project's output
  until the project takes it; a project made after the install uses the newer one. Taking a component's update
  (`theme.refresh`) moves that component only: the theme lock's release stays the one the site is styled with.
  Listing, installing and offering themes, the missing-theme repair and new projects still read the release loaded
  under the ID.
- **Moving a project to a newer release (#5353).** When the release loaded under the site's theme ID is newer than the
  one it adopted, and both are pinned by digest, Project health → Updates offers it as a whole (`themeUpdates`'
  `release`, `src/engine/theme-updates.ts`): what its site-wide styling changes (base stylesheet, the token defaults the
  site doesn't override, fonts added and dropped, the default motion when the site sets none), the theme's components
  that can take its version, judged as `theme.refresh` judges them once the site is on it, and those that stay, with
  why (a section the release no longer has among them). The site's own theme's components are offered with the
  release only, never one at a time. It is held while the site chose a font, or set a value of its own for a style,
  that the release no longer has. Taking it is one `theme.refresh` with `release` (the release the site is on and the
  newer one, each by version and digest) and `expected` (every component update listed, as listed): the theme lock
  records the newer release, those components move to it, and the ones held keep their versions and lock entries, so
  one undo restores all of it. Another release installed since, or another set of updates, is refused, to be looked at
  again. The assistant takes the same step with `update_theme_release`, offered to a whole-site run. While the project
  is open, the session keeps the release it moved off as one it uses (`themeReleasesInUse`), so Undo can return to it.
- **Comparing the site's pages first (#6335).** The offer's Compare your pages shows one page of the site before and
  after the update, side by side in live frames, at a desktop's or a phone's width
  (`src/renderer/src/panels/health/ThemeReleaseCompare.tsx`, whose code loads when it is first opened). It starts on the
  page in front, else Home, and offers every page and entry the update changes something of, though not the archive
  pages or the not-found page, and shows each at rest, without its entrances. Main applies the very operation the
  update sends (`themeReleaseOperation`, `src/shared/theme-release.ts`) to a copy of the project's documents in memory
  (`src/main/theme-release-preview.ts`) and writes both pages with the site's own generator under the preview server's
  cache, as a saved version's view is (`prepareThemeReleasePages`): the project, its files, its History and its theme
  lock are never touched, and both pages go as the dialog closes. A change to the site, or another release installed,
  prepares them again, and Update is held there until both are on screen as they would be now.
- **Telling the author a newer release exists (#5460).** A project open for editing whose theme has a newer release
  than the one it adopted, installed here or offered by the theme catalogue, shows a quiet row above the editor
  (`ThemeReleaseNotice`, `src/renderer/src/components/ThemeReleaseNotice.tsx`; the rules are
  `src/renderer/src/lib/theme-release-notice.ts`). It names the release installed here first, since Project health can offer
  it at once and a later one can hold back what it allows, and otherwise the catalogue's; it leads into Project health's
  update. A release only the catalogue offers is downloaded first, as Settings → Themes updates a theme, beside the
  project's own release, which stays kept; Project health opens at the update once the project offers it, and the site
  keeps its look until its author takes it. Dismissed, the notice stays away for that release on this computer (kept
  in the app's local storage by project ID and theme, never in the project) until a later one appears, while Project
  health keeps listing the update, with Download for a release only the catalogue offers. Nothing is said for a
  development release or a release no digest pins, a project on a release SiteOrigin withdrew (its replacement is
  offered in its place), a project open read-only or in Content mode (its design is locked), another computer's project in a live session, or before the
  catalogue has been read.
- **Collecting kept releases.** After each load, and whenever the revocations grow, the app works out which kept releases no project needs (`keptReleasesToDrop` in `src/main/packs/kept-releases.ts`). One is needed while the open project or an AI run's checkpoint uses it, or while a project in the recent list records it and its theme is installed (its folder is there, whether or not it loaded this time), unless SiteOrigin withdrew it. A recent project's release is read from its theme lock, or, when its folder can't be read (a drive that isn't connected), from the pin the recent list records for it, kept current while it is open. When a lock doesn't answer within two seconds, or the settings couldn't be read, every kept release counts as recorded that round. A first-party release is also needed while an unsigned theme reuses code that only it brings. A withdrawn release nothing open uses goes at once; any other goes only once it has stayed unneeded for 30 days (`dropUnneededKept` in `src/main/packs/install-recovery.ts`, which records when each was first found unneeded beside it), so a lock that couldn't be read, a load that failed once or a project put right after a crash never costs a project its only copy. Settings → Themes lists each theme once, says which releases it keeps for projects, and Remove deletes the theme with every release kept for it. A theme whose release the open project adopted can still be updated, since that release is kept, unless an AI edit is under way.

## The theme catalogue index

The published releases are listed in one signed catalogue index (#4979), which studio-themes' Catalogue workflow writes
and signs and the app fetches and checks. Its types and the rules that read it are `src/catalogue/catalogue-index.ts`;
reading, verifying and signing the file are `src/main/packs/catalogue-index.ts`, which studio-themes runs through its
`studio/` submodule, so both sides use one format and one check. Fetching and caching it (#4985, below), installing
from it (#4987) and repairing a project's missing theme (#4993) build on these; the rules below are what they apply.

- **One signed object.** The file holds the index as canonical JSON (RFC 8785), base64, beside the ID of the key that
  signed it and an Ed25519 signature over the payload's exact bytes, so a cache can never pair one index with another's
  signature. Only the verified bytes are read.
- **What it carries.** A format version, a sequence number that rises with every index, when it was issued and when it
  expires, and every release SiteOrigin has revoked (theme ID, version and manifest digest, with the reason). Each
  theme has its ID, name, description, author, licence and tags, and each release its version, its `.sopack`'s URL,
  size and SHA-256, its manifest digest (the one a project pins), its publish date, whether it is listed or archived,
  the release format, document schema and app versions it runs in, and what it offers: its site kits (with their site
  types, pages, style variation and whether they have sample pictures) and default kit, its style variations and their
  swatches, the fonts its tokens use, and its covers: all of them, or only those a gallery opens with beside the address
  of a file that lists every one (#5877, "Previews files" below). What a release offers is on the release, so an older release
  never advertises a kit only a newer one has. It may also carry discovery details for a gallery (#5139, below).
- **Two keys.** The catalogue key signs the index and nothing else: `TRUSTED_CATALOGUE_KEYS` is a list apart from the
  release keys (`TRUSTED_PACK_KEYS`), and neither is read for the other's files. Each list holds only SiteOrigin's
  production key for its role (#4978): `siteorigin-release-2026` for releases, `siteorigin-catalogue-2026` for the index.
- **What the app refuses.** A key it does not trust for the catalogue or a bad signature; a malformed payload,
  including a site type outside `SITE_TYPES` and a field the format doesn't name; an index older than the highest sequence it has accepted, or a different
  one with that sequence; two manifest digests for one theme and version, or one digest for two releases, within the
  index or against any index accepted before; and an index that leaves out a revocation an earlier one made. What the
  accepted indexes add up to is `seen` (`CatalogueIndexSeen`), which the app keeps with the last index it accepted.
- **Signing.** `signCatalogueIndex` refuses to sign an index the app would refuse on its own, and, given the `seen` of
  the index published before, one the apps that accepted it would refuse.
- **Discovery.** An index is used to browse and install themes only until it expires, and not while the computer's
  clock reads more than five minutes before the index was issued, since it can't then tell whether it has expired
  (`discoveryProblem`). Either way the index is still accepted, for its revocations.

### What studio-themes publishes

The format takes more than studio-themes publishes today. This is what the app can count on from the production
catalogue at `https://themes.siteorigin.com/`:

- **One address changes.** `index.json` is the only file that is ever replaced, and it is cached for 60 seconds. It is
  signed with `siteorigin-catalogue-2026`, and signed again each week, so it is never left to expire.
- **The current release alone.** The index lists each theme's current release, never an archived one. A version is
  published once and versions only rise, so a new release replaces the one before it in the index. A project pinned to
  an older release falls back to the newest one that runs here (`releaseForPin`).
- **Everything else is named by its SHA-256** and never changes, so it is cached for a year: archives at
  `releases/<id>/<version>/<sha256>.sopack`, covers at `covers/<sha256>.webp` and full-length captures at
  `renders/<sha256>.webp`, each size of either (#5652) a file of its own, and previews files at `previews/<sha256>.json`
  once it publishes them (#5877, below). A file the index stops naming is deleted 14 days later, so an app holding a slightly older
  index can still fetch it.
- **A release can gain pictures and counts but never lose them.** Publishing the same release again may add counts and
  captures it lacked. It never changes the archive or the covers, and never replaces a capture already listed.
- **Withdrawals** come only from studio-themes' reviewed `catalogue/revoked.json`, and a revocation is never dropped.
- **Releases** are built and signed by `/release` in studio-themes, on GitHub Actions from its `develop`: each theme is
  built twice, the two builds must come out byte for byte the same, and the release key signs the result. The Catalogue
  workflow then publishes exactly what was signed, without building it again.

### Discovery details

A gallery sorts designs by newest, marks new arrivals, leads with featured designs, says how much a design includes
and lets a person scroll a whole page (#5135). The index can say all of that (#5139). Every one of these fields is
optional, and an index with none of them verifies as before:

- **When a theme first appeared**: the theme's `firstPublishedAt`. A release's `publishedAt` moves with every fix
  release; this doesn't.
- **When each kit first appeared**: the theme's `kitDebuts`, a list of `{ kit, firstPublishedAt }`, each kit at most
  once and each one a kit some release of the theme offers. It sits on the theme rather than its releases, so every
  release that offers a kit agrees on its date. A kit left out has no date.
- **Featured designs**: the index's `featured`, a list of `{ theme, kit }` in SiteOrigin's order, each pair once, each
  naming a theme in the index and a kit one of its releases offers (listed, archived, or one that doesn't run in this
  app). SiteOrigin reorders it by publishing a new index, with no new release of any theme. A picker matches it against
  the designs it shows and passes over the rest.
- **Rating**: the theme's `rating`, a number from 0 to 10, higher first (#5566): editorial priority from studio-themes'
  `catalogue/ratings.json`, the one place the values are kept, never a review score and never shown. Any finite decimal
  in that range, kept at full precision, so 8.91 and 8.92 stay apart; it is canonical JSON like the rest of the
  payload, so `8.90` or `-0` is refused, as is a value out of range or not a number. Like `featured`, it changes with
  a new index and no new release.
- **Content counts**: a release's `offers.counts`, `{ components, pageLayouts, patterns }`, all three or none: its
  components (shell parts aside, as Settings → Themes counts an installed theme's), page layouts and patterns, within
  the caps the release manifest sets (400, 400 and 800). Absent means unknown; a zero is a count.
- **Full-length page renders**: a release's `offers.renders`, a list shaped like `offers.covers` (kit, page, viewport,
  style variation when not the kit's own, URL, size, SHA-256, width, height, smaller `sizes` when it has them and alt text), at most 4,096 of them (as
  covers, #5283), at most one of each page on each viewport in each style, each of a kit, page and style the release
  has. A page may have a cover, a render, both or neither. The limits are `CATALOGUE_PICTURE_LIMITS`
  (`src/catalogue/catalogue-index.ts`): a render is exactly as wide as its viewport's capture in pixels, twice its CSS
  width (`CAPTURE_VIEWPORTS`, #5211: 2,560 pixels on a desktop and 780 on a phone), at most 16,383 pixels tall (the most a WebP picture can be, so a page
  taller than that is cut there), and at most 4 MB, the most the picture fetcher reads (below). Like a cover, it is
  served only as one of the picture types the fetcher takes (AVIF, WebP, PNG or JPEG). Covers keep their own
  rules: a cover heavier than 4 MB still verifies, so an index that lists one still brings its revocations, and the
  fetcher refuses it when it is asked for.
- **Smaller sizes** (#5652): a cover or a render may list `sizes`, the same picture at each smaller width it is
  published in, narrowest first: each `{ url, size, sha256, width, height }`, narrower than the picture itself and as
  tall as its width makes it, to the nearest pixel (`heightAtWidth`), so it shows exactly as much of the page. At least
  one and at most eight, no width twice, each a file of its own (no digest at two widths), and a render's each at most 4 MB. Absent, the picture is published at its full
  size alone, and that is fetched wherever it is shown: so it is for a release published before pictures came in sizes,
  until its theme's next one. One index can list both kinds. An empty list, or one out of order or out of shape, refuses
  the index whole, and an app from before them refuses an index that lists any. With all of them the index holds about two and a half entries for each picture: one with twice the 5,648 pictures published in
  December 2026 still fits its limits (`CATALOGUE_INDEX_LIMITS`).

The editor's catalogue view carries them as the index gives them (`ThemeCatalogueView`, below): each theme's
`firstPublishedAt`, `kitDebuts` and `rating`, each release's `offers` as listed, and the view's `featured`, which is empty when
the index has none or may not be used now; it can name designs the view doesn't offer, which a picker passes over.
Pickers reach it through `useProjectThemes`, whose `view` is the catalogue as it was read. The Themes view sorts by it
(#5149, #5675, `src/renderer/src/lib/design-order.ts`): Hot, the default (the featured designs, then the rated themes,
the hottest first, then the index's order, installed or not), Newest (a kit's `kitDebuts` date; when the theme dates none of its kits, its `firstPublishedAt`; undated designs last), Top picks (the
rated themes by rating alone, the highest first, then the index's order, with no featured designs leading and no lift
for a new theme) and Name, with Newest offered only while some design has a date and Top picks only while some theme
has a rating. A theme's heat (`src/catalogue/design-hot.ts`, a pure function of its rating, its `firstPublishedAt` and
the clock, which studio-themes' web gallery can import) is its rating plus a lift of 1.5 on the day it launches,
easing to nothing over 28 days: a new theme rated a little below the established ones leads them for its first weeks,
then settles where its rating puts it. A launch date ahead of the clock counts as launching now; a theme with no date
takes no lift. Hot is the order every surface that offers designs shares
(`src/catalogue/design-priority.ts`): New project, Welcome (which shows the featured designs first, then a range of
kinds of site from as many themes as fit) and the startup finder's `search_designs`. The view's `ranked` lists every
theme the index does, in its order with its rating and `firstPublishedAt`, also one with no release this app can use, so an installed
release of it keeps its place; the finder's inventory reads it as the gallery does. A search ranks by how well each
design matches first (named for it, then the rest of its kit, then only its theme's words), and only among designs
that match as well as each other by heat (or under Top picks, rating), then the index's order; in the finder a filter asks for something too, so
only browsing everything leads with the featured designs. A theme with no rating follows the rated ones in the index's
order and stays on offer. Name and Newest leave ratings out. A design is marked New when it appeared within the last 14 days (or up to a day ahead of the clock), or
when it wasn't among the catalogue's designs the Themes view showed the last time it was open (kept on this computer,
`design-seen.ts`); before the view has first shown any, only the recent rule applies, so a fresh install doesn't mark
the whole catalogue New. Welcome's Themes entry says when there are New designs the view hasn't shown yet. Counts and
full-length previews are the Themes view's later issues.
The publisher drops a kit from `kitDebuts` and `featured` when it drops the last release in the index that offers the
kit: `signCatalogueIndex` refuses the index until it does.

### Previews files

Every picture of every release is far more than the first download needs: in December 2026, 14 themes' pictures took
12 of the 16 MB an index may be (`CATALOGUE_INDEX_LIMITS`), nearly all of it for pages, styles and screens nobody had opened.
So a release may move its list of pictures into a **previews file** of its own (#5877), and the index then lists only
what a gallery opens with. Search, ranking, filters and choosing a kit need nothing more than the index.

- **In the index**, `offers.previews` is `{ url, size, sha256 }`, as any other file is named, at most 8 MB
  (`CATALOGUE_PREVIEWS_LIMITS`). `offers.covers` then holds the release's opening covers alone (`openingCovers`,
  `src/catalogue/kit-covers.ts`): for each kit, the desktop cover its card shows, the same screen on a phone, and the
  first page only that kit has, which Welcome pictures it by. The index refuses more than four covers of a kit
  (`CATALOGUE_OPENING_COVERS_MAX`) and any `renders` beside `previews`.
- **The file** is canonical JSON: `{ format, theme, version, digest, covers, renders? }` (`CataloguePreviews`), with
  every cover, the opening ones among them, and every full-length render, each as the index would list it and under the
  same rules (`CATALOGUE_PICTURE_LIMITS`, one of each page, screen and style, and every page in a style it draws).
- **It is trusted through the index.** The file carries no signature: the signed index gives its size and SHA-256, and
  `readCataloguePreviews` refuses anything else, a file of another theme, version or manifest digest, a picture of a
  kit, page or style the release lacks, and one that leaves out a cover the index lists.
- **Publishing.** `splitCataloguePreviews(theme, release, url)` (`src/main/packs/catalogue-index.ts`) takes a release
  with all its pictures listed and gives back the release as the index should list it and the file's bytes, the same
  ones every time. builder-themes uploads the file under its SHA-256 (`previews/<sha256>.json`) before the index that names it.
  Deleting a file the index stopped naming must count the pictures the named previews files list as named too.
- **A release without `previews`** lists all its pictures in the index, as builder-themes publishes them until it moves
  to previews files. One index can hold both kinds.

At 100 themes of about five kits each, with real page counts, styles and picture sizes, the index is under a quarter of
its limit (`tests/unit/catalogue-previews.test.ts`).

The editor asks for a file with `app.cataloguePreviews(sha256)`, only when someone needs more than the opening covers:
opening a design, choosing a style the index has no cover in, resting on a card, a showcase's styles coming into view,
the pages dialog in Settings → Themes and Site styles, the startup chat's `view_design_cover`, or saving previews for offline work.
`useThemePictures` (`src/renderer/src/lib/catalogue-previews.ts`) asks once for each file and keeps the last few. While it loads,
the design shows its opening covers and stays ready to install. When the file can't be had, that design says so with
**Try again**, and every other card works as before.

### Revocation

A revocation matches a release by its manifest digest alone: the SHA-256 of `pack.json`, which names the theme and
version, so every copy with that digest is that release however it arrived. Revocations only ever accumulate. With the
revocations of the newest index it has verified, the app applies them to:

- **Catalogue installs.** A revoked release is never offered or installed, listed or archived (`offeredReleases`,
  `catalogueRelease`), and the install checks again just before the release is put in place
  (`src/main/packs/install-catalogue.ts`). A project that opens read-only because the release it pins is missing, and
  withdrawn, can be offered a newer release its pin accepts from a current catalogue instead (`releaseForPin`,
  `src/main/packs/missing-theme.ts`), when there is one.
- **Copies already installed.** Settings → Themes marks an installed or committed copy of a revoked release as withdrawn
  (`packRevocation`, `installedThemeNews` in `src/renderer/src/lib/settings-themes.ts`), and for SiteOrigin's own
  release in the themes folder offers the newer one a current catalogue lists for this app, when there is one. The copy
  still loads, and a project that pins it still opens with it: the loader doesn't read revocations.
- **Releases kept for projects.** A withdrawn release is kept only while the open project or an AI run's checkpoint
  uses it: an install that replaces it then keeps it for them, and collection lets it go once neither does. A project
  whose withdrawn release has gone is offered its replacement, never the withdrawn release, as above.
- **`.sopack` files installed by hand.** The file install doesn't read revocations either: a theme file of a revoked
  release installs, subject to the file install's usual checks, and Settings then marks it as withdrawn like any
  installed copy. An unsigned release with another digest is another release, and data only as before.
- **Code other releases reuse.** An unsigned installed release may reuse only code a first-party release brings, and the
  loader still counts a revoked first-party release's code among it. `reviewedCode` works out the reviewed code without
  the revoked releases, but nothing calls it yet.

A theme author's development release is trusted for the launch that names its folder, which is their own decision, and
no revocation reaches it.

**Offline, or with an expired index.** Revocations never lapse: an app that can't fetch a current index keeps applying
every revocation of the newest index it verified, expired or not, as above. It offers and installs nothing from an
expired index, says the catalogue is out of date, and keeps loading every installed release, so projects open as they
did.

### Fetching and caching it

The main process fetches the index (#4985, `src/main/packs/theme-catalogue.ts`) from `index.json` in the catalogue's
folder, through `safeFetch`, and asks again with the ETag of the copy it has, so an unchanged catalogue costs a 304.
The first check waits 30 seconds after launch, as app updates do, then the catalogue is checked again four hours after
each check ends. Between those, Welcome and the window ask for checks of their own (#5138, `checkIfDue`), so a theme
published while the app runs is picked up at the next one that works: the first time Welcome shows uncovered in a
launch it checks at once (Welcome sends `app.welcomeShown()`), and after that Welcome shown again or the window brought
back in front checks once the last check that worked is ten minutes old, measured from when it was checked (none
accepted yet, or a wall clock moved back, makes one due). Those checks never run beside one under way, wait twice as
long after each failed check in a row (from ten minutes, at most the four hours, timed on a clock that never goes back),
and the window's focus never brings the launch's first check forward. Each index fetched is verified against the history of those accepted before; one that is refused
changes nothing. The last index accepted, exactly as fetched, is saved with that history (`seen`) and its ETag in one
file in `userData`, written in one step. Each catalogue has a file of its own, `theme-catalog-<hash>.json` named from
its index's address (`catalogueCacheFile`), so a launch pointed at another catalogue never leaves a history behind that
refuses the production catalogue afterwards. At launch the saved copy is verified again against its
own history before anything is shown from it; a record that can't be read is set aside and the next index that
verifies replaces it.

The editor asks for the catalogue with `app.themeCatalogue()` and hears each change as `theme-catalog:changed`
(`ThemeCatalogueView`, `src/catalogue/theme-catalogue.ts`): the themes it could install or update now, each with the
releases it may install (listed, built for this app's release format, document schema and version, not revoked; the
newest first, each with what it offers), and whether it is installed, installed with an update available, or not
installed, with the index's discovery details (above). The catalogue's state is `fresh` (fetched, or confirmed by a
304, within the last check's interval), `stale` (a saved copy, because the catalogue couldn't be checked, with the
reason), `expired` (nothing offered), or `unavailable` with the reason. `searchThemeCatalogue` searches the themes'
names, tags and descriptions in the editor.

Where a launch reads the catalogue from is `src/main/packs/theme-catalogue-source.ts`:

- **A launch a person makes**, packaged or from the source (`npm run dev`, `npm start`) alike, fetches the production
  catalogue (`PRODUCTION_CATALOGUE_BASE_URL`, `https://themes.siteorigin.com/`), or the folder
  `SITEORIGIN_CATALOGUE_URL` names (an `https://` address). `SITEORIGIN_CATALOGUE_URL=off` turns the catalogue off.
- **An automated launch** never touches the network. A test points it at a fixture with `SITEORIGIN_CATALOGUE_FIXTURE`:
  a folder holding the signed `index.json` and `catalog-key.pem`, the public key it was signed with under the key ID
  `test-catalog`. Nothing of a fixture is saved, and the end-to-end harness never passes either variable on from the
  developer's shell.

The gallery's tests share one large fixture (#5139), `tests/unit/fixtures/gallery-catalogue.ts`: eight themes and 37
site kits on offer, some with each discovery detail and some without, featured designs of both kinds and one no
release on offer has, an archived release offering a kit the newest dropped, a withdrawn release, and a real PNG for
every cover and render it lists, in each of its sizes. Written to a folder, the releases with full-length renders list
their pictures in previews files and the others list theirs in the index. Its dates are set from the time it is written,
so it is always current and some of its designs are always new, and it is signed with a key made for it. A unit test
writes it with `writeGalleryCatalogue(dir, now)`; an end-to-end script writes it with
`tsx --tsconfig tsconfig.node.json tests/e2e/fixtures/gallery-catalogue.ts <dir>` and launches with
`SITEORIGIN_CATALOGUE_FIXTURE` naming the folder (`tests/e2e/gallery-catalogue.mjs`). Its archives are published
nowhere, so installing one of its themes fails to download.

### Covers and renders

A theme's build draws each site kit's pages as a visitor first sees them, on a desktop and a phone, in the kit's own
style and again in each other style variation of the theme (#5133, `renderCovers` in `scripts/packs/previews.ts`). A
cover drawn in another style names that variation (`variation`, in `covers.json` and the index's alike), so a picker
shows a kit in the style chosen for it: New project's Style choice, and the variation App settings › Themes names.

**Catalogue covers travel beside a release**, as full-length captures do (below). `renderPreviews` returns them as
`covers`, and `writeCovers(dir, covers, { id, version, digest })` writes them into a folder of the build's output:
`covers/<viewport>.<kit>.<page>.webp` in the kit's own style and `covers/<viewport>-style.<kit>.<page>.<variation>.webp`
in another (`coverFile`), and `covers.json`, which names the release they show (theme, version and manifest digest) and
lists each cover with its kit, page, screen, style, size in pixels, alt text, size in bytes and SHA-256, and its smaller
`sizes` (below). A cover is WebP at quality 80 whatever it weighs: only one heavier than the 4 MB the app fetches for one
picture (`CATALOGUE_PICTURE_LIMITS`) is encoded at a lower one. The catalogue
publishes them by digest and lists them in its index (`offers.covers`). An installed kit uses the first screens
its pack carries for the chosen style, where present (`installedKitCovers` in `src/catalogue/kit-covers.ts`).
Otherwise it uses the signed catalogue's pictures of the installed release or a matching kit in the newest listed
release (`installedReleaseOffers`). Where neither has a picture, the gallery uses drawn starters and section thumbnails.

**Each picture comes in several sizes** (#5652), so a gallery card never downloads, keeps and decodes what the stage
needs. Beside its full size (2,560 pixels wide for a desktop, 780 for a phone) each cover and each full-length capture is
made at the widths in `PICTURE_WIDTHS` (`src/catalogue/content.ts`): 640 and 1,280 for a desktop, 390 for a phone. All
are resized from the one drawing and encoded at the same quality, and a picture's file name gains its width:
`covers/desktop.<kit>.<page>.640w.webp`, `captures/phone-style.<kit>.<page>.<variation>.390w.webp`. `covers.json` and
`captures.json` list them under the picture's `sizes`, narrowest first, each `{ file, width, height, size, sha256 }`, and
the catalogue's index lists each with its address, for every release built with them. The widths are part of a picture's cache key, so changing them draws
it again. A cover carried inside a release has its one file.

The editor fetches a picture at the narrowest width that fills its place in device pixels without being enlarged
(`useNeededWidth` in `src/renderer/src/lib/catalogue-image-width.ts`, `pickWidth` in `src/catalogue/kit-covers.ts`), or
draws a wider one it holds already. A gallery card up to 320 CSS pixels wide on a 2× display takes the 640, and so does
its hover swipe; the stage takes the 1,280 on a 1× display and the full size on a 2× one. A larger window or a denser
display fetches a wider copy, which takes the old one's place once it has decoded; a smaller one changes nothing, and a
wider copy that can't be had leaves the picture as it is. The stage fetches the first screens of a kit's other pages at
the width it would draw them, chosen by the same function (`fillingWidth`), which allows a CSS pixel for a frame's
rounding so that neither asks for the next width over a fraction of one. A picture the index lists without sizes has the one width, so every place draws that.

The pickers show a release's covers (`offers.covers`) and its full-length renders (`offers.renders`) for a detail view
to show; the editor gets either only from the main process (#5062,
`src/main/packs/catalogue-images.ts`): `app.catalogueImage(sha256)` names a picture by its digest alone, never an
address, and only a cover or render, in any of its sizes, that a release the catalogue offers now lists is served
(`ThemeCatalogue.offeredPicture`), in the index or in a previews file read since launch that the index still names
(`ThemeCatalogue.offeredPreviews`); a digest listed at two sizes, as covers, renders or one of each, is served as
neither. A picture is fetched when first asked for, through `safeFetch` over https, and refused unless its size and
SHA-256 are the index's; one that isn't is discarded. Accepted pictures are kept by digest in `catalog-images/` in
`userData`, checked again each time they are read, within 512 MB for automatic caching (`CATALOGUE_PICTURE_LIMITS.bytes`, 4 MB, at
most each, which the index holds every render to), and the ones used longest ago are removed first. The cap is sized for
what a person looks at (`CATALOGUE_IMAGES_SIZED_FOR`): 150 kits browsed as cards and 50 of them looked at whole on a 2×
display, 388 MB at what pictures weigh on average. The answer is `ready` with the bytes, `offline` when the server couldn't
be reached and no copy is kept, or `failed` with the reason; `useCatalogueImage`
(`src/renderer/src/lib/catalogue-image.ts`) adds the loading state and owns the blob URL a picker draws. An automated
launch reads pictures from its fixture's `images/` folder, each file named by its SHA-256, and fetches and keeps nothing.
Previews files are fetched, checked, kept and evicted the same way in the same folder, so one opened before is there
offline. A release published again with other pictures names another file, and the old one is served no more.

### Downloads for offline work

**App settings › Downloads** uses the same installer and queue as the gallery. Installing a theme makes its
designs available across projects and launches. In the gallery, **On this computer** selects the installed releases
even when the catalogue lists updates. SiteOrigin Studio starts with that filter when disconnected and checks the catalogue
on reconnect. A design selected locally keeps its release while the author names the site.

**Save previews** downloads the additional pictures the gallery uses for the installed release's digest, including
each published size. `src/catalogue/preview-files.ts` skips the pack's own first screens and counts shared files once.
A release with a previews file has that file saved with them, read first to learn what there is to save: until it can be read,
the size isn't known and the row says the previews couldn't be checked.
`src/main/packs/preview-downloads.ts` records a complete set in `catalog-images/downloads.json` and keeps it outside
the automatic cache allowance. Removing the download, replacing the theme or removing it releases the pictures
that no other download needs. Every request still needs a current listing in the verified index. An expired index
therefore hides those extra pictures until refreshed. The theme's files and its own covers stay available.

### Full-length captures

Beside its covers, a theme's build can capture every page of each site kit whole, from top to bottom (#5140), so a
gallery can show a page below its first screen. `renderPreviews(pack, files, cacheDir, { captures: true })`
(`scripts/packs/previews.ts`) draws them in the kit's own style and again in each of the theme's other style
variations, as it draws covers (#5283), in the same pass as the covers, each page loaded again at the capture's
density, and returns them as `captures`; `writeCaptures(dir, captures, { id, version, digest })` writes them into a
folder of the build's output: `captures/<viewport>.<kit>.<page>.webp` in the kit's own style and
`captures/<viewport>-style.<kit>.<page>.<variation>.webp` in another (`captureFile`, named as `coverFile` names covers),
and `captures.json`, which names the release they show (theme, version and manifest digest) and lists each capture
with its kit, page, screen, style (`variation`, absent for the kit's own), size in pixels, whether it was cut, its alt
text, its size in bytes, its SHA-256 and its smaller `sizes` (above). A capture's cache key names its style, so one drawn in one style is never
found for another, and the catalogue index takes a render in any of the release's styles (`variation`, up to 4,096 a
release, as covers). studio-themes needs no tooling of its own for them: through its
`studio/` submodule, its release build passes `captures: true` to the `renderPreviews` call it already makes and
writes them with `writeCaptures` beside each archive, as it writes the covers with `writeCovers`, and its catalogue
publishes both by digest (#5139, siteorigin/studio-themes#118). This repository's own `npm run build:packs` draws neither,
since nothing it builds is published.

- **Limits.** `CAPTURE_VIEWPORTS` (`src/catalogue/content.ts`) lays each page out on its cover's screen (1280 × 800 at
  desktop width, 390 × 844 on a phone, so a section as tall as the screen stays that tall) and draws it at two pixels
  to each CSS pixel (`deviceScaleFactor`, #5211), so the Themes stage, which shows a page at its own CSS width, has a
  pixel of the picture for each pixel of a 2× screen. A capture's entry gives the picture's own size (2,560 pixels wide
  at desktop width, 780 on a phone), and the stage takes the page's CSS width from its screen, never from the
  picture. Its cap is in CSS pixels: 8,000 tall at desktop width and 8,191 on a phone, so the picture is never taller
  than the 16,383 pixels a WebP can be (the index's `renderHeight`), and 4 MB on either, the most the picture fetcher
  reads, so like a cover it is drawn at full quality whatever it weighs within that. Foundation's 22 captures, built from its committed release, are 2,068 to 8,114
  CSS pixels tall (4,136 to 16,228 pixels) and weigh 7.3 MB together at their full size, 885 KB at most, and 3.6 MB
  more in their smaller ones, none of them cut, in their kits' own styles; each further style adds as many again.
- **Cut, not refused.** A page taller than its cap is cut at the end of the last section that ends in the final quarter
  above the cap, or at the cap itself when none does (`cutAt`), and its entry says `cut`. A capture heavier than its
  weight is encoded at lower WebP qualities (80, 72, 64, 56) before it is cut a quarter shorter at a time, never below
  its first screen; the shorter height ends at a section too when one ends in the final quarter above it, and a page
  whose first screen is still too heavy gets no capture. A page that can't be drawn whole (a picture or font that doesn't load) gives its kit no captures,
  and fails a build that requires them, as covers do.
- **Beside the archive, not in it.** Captures never go into the signed `.sopack`, and nor do covers: only a person
  browsing themes needs them, every install downloads the archive, and the weight grows with every kit and style
  (Foundation's 22 captures weigh 7.3 MB, and its 110 covers about 9 MB). The catalogue publishes them beside the
  archive and lists them in its index by size and SHA-256 (#5139), so they are checked without being signed into the
  release.
- **Reproducible.** Captures are cached by their page's HTML, fonts and pictures and by how they are drawn, so a
  rebuild finds them rather than drawing them again, and the same page makes the same bytes.

## Development themes

Theme authors see a theme they are making in the editor by naming studio-themes' build output at launch (#3781):
`SITEORIGIN_DEV_PACKS` lists folders, separated as `PATH` is, each holding release folders as `resources/packs/` does
(`dist/packs/` and `dist/packs-dev/`). CONTRIBUTING.md ("Theme releases") has the command.

- `src/main/packs/dev-packs.ts` reads the variable once per launch. A relative folder is read from where the app was
  started, the installed themes folder is never one, and an automated launch reads none unless its launcher also
  passes `SITEORIGIN_ALLOW_DEV_PACKS=1`. With no folder named, nothing changes: no added folder and no added trust.
- The loader (`src/main/packs/loader.ts`) gives those folders the `dev` source. A development release may bring Svelte
  code of its own without `pack.sig`; its code is still held to its manifest
  (`packManifestProblems`). It takes the place of the committed release with its ID where one loads (an automated
  launch), in that release's place in the catalogue, and leads the themes in `BUNDLED_PACKS` order where none does, so
  Foundation built from a checkout is still the default theme; one with an ID of its own follows the
  app's themes. An installed theme keeps its ID, and two development folders with one ID load neither, even when one of
  them fails its checks. The code an installed theme may reuse stays the first-party releases' code.
- The folders are read at launch and by their reload, and only then: installing or removing a theme keeps the
  development releases last read, so a release part way through a rebuild never takes the place of the one the open
  project uses. A folder linked to the installed themes folder since launch is left out of the next read.
- A refused development release is listed with its folder and reason where refused installed themes are (Welcome, Site
  styles), and in Settings → Themes, which reloads the folders (`packs:reloadDev`). A reload that would take away a
  development theme the open project needs (its own, or an AI run's checkpoint's) changes nothing and says why;
  otherwise the open project's generated files follow its theme and its theme updates are worked out again, as do
  what the editor shows from the catalogue (tokens, Insert and Components, thumbnails, previews and live-session
  guests' shipped-copy checks). The reload waits for the open project's edit in progress, so a theme switch landing
  meanwhile is seen.
- `tests/e2e/theme-check.mjs` checks a development theme end to end (CONTRIBUTING.md, "Theme releases"): a project from
  each kit in its own style and the default kit in each style variation, exported, and the exported pages opened and
  screenshotted at two widths. The test
  driver reaches development folders only from `SITEORIGIN_DRIVER_DEV_PACKS` in its own environment, and its
  `session.start` makes a project from a loaded theme (`project`), for an agent driving the app.
- A project's theme lock records no digest for a development release, which is rebuilt under one version: a project
  made with development Foundation opens for editing only while a development release of it is loaded (or, in an
  automated launch, the committed one): with an installed one in its place, the lock names no copy to check it
  against. Shipped-copy grants for live-session guests and
  the form-routing review treat a development release as not shipped. An editable export's sync script carries a
  development release of a theme of its own, as it does an installed theme; its README names no theme to install,
  since a project with no digest pin does not open with an installed release. Placed components are ordinary project
  files, so exported sites carry nothing of this.
