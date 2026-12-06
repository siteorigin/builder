# Themes

A theme is a coherent set of starting points: its components, and the content built from them. Themes are authored
in the private [`siteorigin/builder-themes`](https://github.com/siteorigin/builder-themes) repository; the free ones
(those `BUNDLED_PACKS` in `src/catalogue/pack.ts` declares: Foundation, and its development fixture `foundation-alt`)
are built into `resources/` by `npm run build:packs` (CONTRIBUTING.md, "Theme releases"), and sold ones are installed
from a signed `.sopack` file.

## What a theme ships

`ThemePack` (`src/catalogue/pack.ts`) extends `ThemeContent` (`src/catalogue/content.ts`):

| Content | What it is | Where people meet it |
| --- | --- | --- |
| Components | Svelte 5 components with manifests, copied into a project when placed | Insert |
| Page layouts | A whole page of sections, filled with sample copy | Pages → Add page → Starts with; `page.create` `layoutId` |
| Patterns | One or a few sections arranged and filled for a purpose | Insert → Patterns; `pattern.insert` |
| Site kits | A complete website: pages, shared header and footer, collections with entries, a style variation | New project |
| Style variations | A partial set of token values: another look for the same design | Site styles; `theme.applyVariation` |
| Collection layouts | Entry and archive layouts for collections | New collections (`defaults.entryLayout`) |
| Media | Sample pictures with their licenses | Placed by kits, layouts and patterns when sample pictures are wanted |

Content names components by their ID in the theme (`componentId`), stores only the values it changes, and refers to
what exists only once it is placed through placeholders: `@page:<key>`, `@media:<id>`, `@collection:<key>`,
`{siteName}`, `{pageTitle}`. `src/engine/theme-content.ts` places it (`placeTree`), `src/engine/site-kits.ts` makes a
site from a kit, and the loader (`src/main/packs/loader.ts`, `checkContent`) refuses content that names anything the
pack lacks. Placed content is ordinary project content, with no link back to the theme.

## Mixing themes, switching and redesigning

- Any installed theme's patterns, layouts and components can be placed in any project: `installComponent` takes the
  pack ID, and each component reads the site's tokens. Components outside the site's theme keep their own updates.
- A site switches theme in place (`theme.apply`) only between themes of one `switchFamily` (Foundation and
  foundation-alt), which implement the same component contracts.
- Any other theme is a different design: Site styles → Redesign starts a new project from one of its site kits,
  carrying the site's details, collections and entries, and library over (`src/engine/redesign.ts`). The old
  project is left as it is.

## The theme contract

Every theme defines the core tokens (`CORE_TOKEN_IDS` in `src/catalogue/pack.ts`) and styles the core base classes
(`so-btn*`, `so-section`, `so-surface`, `so-rich*`, `so-link`, `so-form*`, `so-visually-hidden`, …), so a theme's
component may sit on a site of any theme. How it reads CSS variables is one rule, `tokenReadProblems` in
`src/catalogue/token-reads.ts`, held the same way by `npm run build:packs` (and its `--committed` check), by placing a
theme's component on any site, and by builder-themes through its pinned Builder:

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
page, draws links through `Link.svelte` and lays the table out for print. It takes the table as the component
receives it, `ResolvedTableValue` in `src/shared/types.ts`: each cell's links resolved to
`{ href, newTab?, rel?, download? }`, and a link whose target is gone dropped, leaving its words. The stored value,
`TableValue` (a property's `default` in `pack.json`), holds links as `{ type, target }`, which the table shows as plain
words: pass what the component's props give it, never the default from its manifest. `class` goes on the region, and
`--so-table-pin-fill` and `--so-table-pin-text` colour the pinned headings on a section of another tone.

## Installed and sold themes

- A `.sopack` is a ZIP of one release folder. Settings → Themes installs it (`src/main/packs/install-file.ts`): it is
  unpacked into a staging folder, loaded as the app loads installed themes, and only then put in place.
- A release SiteOrigin signed carries `pack.sig`, an Ed25519 signature over `pack.json` (which lists every file's
  hash). A signed release may bring Svelte code of its own and the commercial license
  `LicenseRef-SiteOrigin-Commercial-1.0`; an unsigned installed release brings data only. Trusted public keys are in
  `src/main/packs/signing.ts`; the private key stays outside every repository. `npm run pack:sopack` signs and
  packages a built release.
- License keys of bought themes are kept in `userData/theme-licenses.json` (mode 0600). They only fetch releases:
  an installed theme works offline for good. The store (`ThemeStore` in `src/main/packs/licenses.ts`) is a stub until
  SiteOrigin's entitlement service is live.
