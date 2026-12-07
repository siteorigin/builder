# Joining facts in the editor's text

Secondary text in the editor often carries more than one fact: a page and its address, a language and its
translations, an image's size and format, a status and what caused it. This is how to put them together.

**No character stands between two facts.** Not the middle dot ("·"), and none of its stand-ins: "•", "|", "/", "–",
"—" or "→" used as a joiner between facts. A line of facts glued with one repeated character makes the reader work out how they
relate, and the more often it appears, the more the app reads as text assembled from fields rather than written. Screen
readers also say these characters unpredictably ("dot", "middle dot", or nothing at all), while a comma is always read as
a pause.

Say how the facts relate, or show it with layout and type. In order of preference:

1. **Say it in words.** Most joins hide a relationship that a word states better.
   - a place: `Page at /about/`, `Check failed on Netlify`, `Shared header on 3 pages`
   - a count that belongs to the thing: `English with 2 translations`, `Reading 8 of 12 posts`
   - a process: `Stopping and undoing changes`
   - a time and a place: `Published 3 days ago on Netlify`
   - keys: `Enter to save, Esc to cancel`
2. **A comma for a short run of parallel facts** about one thing: `1024 × 1280, 185 KB, WebP`; `3 columns, 4 rows`;
   `1,200 words, 6 min read`. Two or three facts, rarely more. A longer run wants structure (rule 3) or fewer facts. Facts
   that can hold commas themselves (dates, page titles) are laid out with spacing instead.
3. **Layout and type, where the facts are separate elements on screen.**
   - A status is a badge (`.badge`, `.badge.amber` for a warning): Draft, Pinned, Read only. When a label can be cut
     short, the status goes first, so the ellipsis never hides it (`Draft` before the title, not `(draft)` after it).
   - An address, ID or file name takes its own type (`.mono`, or the muted secondary colour), so it separates itself.
   - Several facts on one line use `Facts` (`components/ui.tsx`): spacing between them, nothing drawn, and a comma that
     only a screen reader hears. The line wraps between facts, never inside one, so no line starts with a stray mark.
   - Labelled values read as a pair: a colon (`Width: 1200 px`), or a two-column row for more than one.
   - Two lists to compare (an order before and after a change) are two labelled lists, not one joined string.
4. **Parentheses for a short qualifier on a name**, when a word would be clumsier: `English (site language)`,
   `Web page (details missing)`, `Card (soft background)`.

Text that is only spoken or shown in a tooltip (an `aria-label`, a menu item's description, a live announcement) is
always a phrase or a comma list, since there is no layout to lean on.

Notation keeps its meaning: an en dash in a range (`50–60 characters`), `×` in dimensions, `›` or `→` along a path
through levels (`Split hero › Eyebrow`, `Assets → Fonts`), and `→` where one value becomes another (`old → new`). A
path is one place named level by level, not several facts about a thing.

## What this does not cover

The exported website's own text follows the site's conventions, not the editor's: page titles such as
`About · Harbour Lane Studio`, the 404 page's title, llms.txt, the visitor-facing translations and the storefront. The
editor's previews of those titles (the SEO view's Search title column and search result) show them as they will be.
Code that parses text written elsewhere (a WordPress SEO title, a zip file name) still recognises a middle dot in it.
