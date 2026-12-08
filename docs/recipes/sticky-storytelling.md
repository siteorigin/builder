# Sticky storytelling recipe

A pinned visual beside narrative panels that scroll past it, in one code component with no script and no scroll
library. The source is `STICKY_STORY_SOURCE` in `src/catalogue/recipes/sticky-story.ts`; paste it into a code component
and change the copy, the panels and the picture.

## How it works

- **Sticky, not hijacked.** From 48rem wide and 36rem tall up the layout is two columns and the visual column is `position: sticky`.
  The page scrolls as it always does: nothing is virtual, nothing listens to the wheel, no panel leaves the flow.
  On a smaller screen the visual sits above the panels, unpinned.
- **Scroll-driven animation is only polish.** A progress bar fills as the panels scroll past (a named `view-timeline`
  on the list), and each panel eases from 75% to full opacity as it crosses the middle of the screen
  (`animation-timeline: view()`). The dimmest a panel gets is still readable; nothing is ever hidden or moved off
  screen.
- **Everything else is the document.** The animations sit inside `@supports (animation-timeline: view())` and
  `@media screen and (prefers-reduced-motion: no-preference)`. Without scroll timelines or with reduced motion, the panels
  are in document order at full strength; with JavaScript off the CSS still runs, and the panels stay readable at 75% or more. In print the visual is not pinned, the bar is dropped
  and panels have no minimum height.
- **Edit mode rests.** `html[data-so-editing]` turns the animations off, so a panel is edited at full strength.

## Adapting it

- Panel count and copy are the `panels` prop; the picture is `image` with its `imageAlt`.
- Keep panels' heights in `min-height` (80vh here); the visual stays pinned for as long as the list is taller than it.
- To change the visual per panel, keep it static HTML too (stack the pictures in the visual column and fade them with
  the same `view()` timeline); never hide a panel's words until a script shows them.
- The motion helpers in `runtime/motion.js` are not needed here. Reach for them only for entrances that CSS timelines
  can't express.

## Tests

`tests/unit/sticky-story-browser.test.ts` compiles the recipe, renders it with no script and holds it to the promises
above in Chromium: sticky alignment while scrolling, the panels readable in order with reduced motion, in print, without
scroll timelines and with JavaScript off, and a still, full-strength Edit mode.
