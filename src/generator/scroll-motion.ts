/**
 * Scroll motion (#5051, #5203, #5379, shared/scroll-motion.ts): a container moving into place as it scrolls into view,
 * and back again as it scrolls out, in plain CSS on a view timeline, so a page served as plain HTML stays plain and the
 * markup is the page's own: each of a page's containers is reached by the class every page node carries
 * (pageNodeClass), in site.css, and each of a design's by its design's class (nodeClass), in components.css. Every
 * element drawn is the subject of a view timeline of its own, so one rule moves each placement of a design and each item
 * of a list as it alone scrolls into view. A site where nothing moves gets not one rule more, nor a keyframe for a
 * preset no container uses.
 *
 * A rise and a slide move only `translate`, and a scale only `scale`, each added to the container's own
 * (`animation-composition: add`), so a shift or size the author set holds and nothing around it moves: the page keeps
 * its layout. A fade takes its opacity from transparent to the author's own. Each starts away from its place (below
 * it, to one side, transparent, a little smaller) and ends in it; once its entry is over the container simply sits
 * as the author made it. A slide is mirrored on a right-to-left page (`:dir(rtl)`), and while any container slides the
 * page's `main` clips what sticks out sideways (`overflow-x: clip`, which makes no scroll container, so the view
 * timeline and sticky positioning still see the page's own scroller), so a slide never gives the page a sideways
 * scroll. The clip is `main`'s and not the root's: the root's would reach the viewport as `hidden`, which on a
 * right-to-left page still moves the page sideways as a slide's overflow grows. A container placed absolutely or fixed,
 * or inside one, may be laid out against something outside `main`, so it never slides (slideStaysInPage).
 *
 * Everything that moves is inside `@supports` for the view timeline, its entry range and additive composition, and a
 * screen whose visitor has not asked for reduced motion; a slide also needs `overflow-x: clip` and `:has()`, for the
 * clip that holds it in, and `:dir()`, so it never runs the wrong way on a right-to-left page. Anywhere else (an older browser, print, reduced motion) the container sits still where the
 * author put it. It holds still too while it holds the keyboard's focus, or the card link wrapped around it does, so
 * what a visitor is tabbing through never moves under them, and, in the editor's preview only, in Edit
 * (`html[data-so-editing]`), so what the author is selecting stays put.
 */
import type { ComponentDefinition, ProjectState } from '@shared/types';
import { isAppearPreset } from '@shared/types';
import {
  activeScrollMotion,
  scrollMotionPlaces,
  slideStaysInPage,
  SCROLL_FADE_FROM,
  SCROLL_SCALE_FROM,
  type ScrollMotion,
  type ScrollMotionPreset
} from '@shared/scroll-motion';
import { nodeClass, pageNodeClass } from '@shared/component-names';
import { EDIT_HOLD_JS } from '@shared/preview-frame';

/** A container that moves with the scroll, and how. */
export interface Rise {
  nodeId: string;
  motion: ScrollMotion;
  /** The class it is reached by: a design's node's own (nodeClass); a page's node's when none (pageNodeClass). */
  cls?: string;
}

/**
 * Every container of the site's pages that moves with the scroll, in a fixed order (by page, then node): its ordinary
 * containers, and those drawn in a list's items or a placement's slots (#5379), each of which moves as it alone scrolls
 * into view. One with an explicit entrance enters instead, as a project edited by hand to have both says; one that
 * holds a malformed value, or a preset that can't play where it sits (see scrollMotionPlaces), stays still.
 */
export function siteRises(state: ProjectState): Rise[] {
  return Object.keys(state.pages)
    .sort()
    .flatMap((pageId) => pageRises(state, pageId));
}

/** The containers of one page that move with the scroll, by node (see siteRises). */
export function pageRises(state: ProjectState, pageId: string): Rise[] {
  const page = Object.hasOwn(state.pages, pageId) ? state.pages[pageId] : undefined;
  if (!page) return [];
  const out: Rise[] = [];
  const places = scrollMotionPlaces('page', page);
  for (const nodeId of [...places.keys()].sort()) {
    const n = page.nodes[nodeId];
    const motion = activeScrollMotion('page', page, n, n?.kind === 'element' && isAppearPreset(n.appear), places);
    // A slide that could escape the page's clip holds still (slideStaysInPage).
    if (motion && (!isSlide(motion) || slideStaysInPage(page, nodeId))) out.push({ nodeId, motion });
  }
  return out;
}

/**
 * Every container of the site's managed designs that moves with the scroll (#5379), by design and then node, each
 * reached by its design's class: one rule for all its placements, each of which moves as it alone scrolls into view.
 * Whether the design is placed anywhere or not: Component Studio draws it alone, and a placement may come any time.
 * `only` takes one design's alone, under its own ID (a design converted to code, whose copy is no design of the site's).
 */
export function designRises(state: ProjectState, only?: ComponentDefinition): Rise[] {
  // A copy being converted to code is already `code`, and still holds the design's tree.
  if (only) return risesOf(only, true);
  return Object.keys(state.components)
    .sort()
    .flatMap((id) => risesOf(state.components[id]));
}

/** The containers of one managed design that move with the scroll, by node (see designRises); of any design with `anyKind`. */
function risesOf(def: ComponentDefinition | undefined, anyKind = false): Rise[] {
  if (!def?.tree || (def.kind !== 'managed' && !anyKind)) return [];
  const tree = def.tree;
  const places = scrollMotionPlaces('component', tree);
  return [...places.keys()].sort().flatMap((nodeId) => {
    const n = tree.nodes[nodeId];
    const motion = activeScrollMotion('component', tree, n, n?.kind === 'element' && isAppearPreset(n.appear), places);
    return motion ? [{ nodeId, motion, cls: nodeClass(def, nodeId) }] : [];
  });
}

/** Whether anything of the site moves with the scroll: a page's container or a design's. */
export const anyRises = (state: ProjectState): boolean => siteRises(state).length > 0 || designRises(state).length > 0;

const SUPPORTS = '@supports (animation-timeline: view()) and (animation-range: entry 0% entry 100%) and (animation-composition: add)';
/** What a slide also needs: the clip on `main` that keeps it from giving the page a sideways scroll, and its mirroring. */
const SLIDE_SUPPORTS = '@supports (overflow-x: clip) and selector(main:has(*)) and selector(:dir(rtl))';
const MOTION = '@media screen and (prefers-reduced-motion: no-preference)';
const DISTANCE_VAR = '--so-rise-distance';
const SHIFT_VAR = '--so-slide-shift';

/** The keyframes each preset plays, named for the preview's bridge (runtime/bridge/scroll-motion-preview.js). */
export const SCROLL_MOTION_KEYFRAMES: Record<ScrollMotionPreset, string> = {
  rise: 'so-scroll-rise',
  fade: 'so-scroll-fade',
  scale: 'so-scroll-scale',
  'slide-left': 'so-scroll-slide',
  'slide-right': 'so-scroll-slide'
};

const KEYFRAMES: Record<string, string> = {
  'so-scroll-rise': `from { translate: 0 var(${DISTANCE_VAR}, 0px); }\n\tto { translate: 0 0; }`,
  'so-scroll-slide': `from { translate: var(${SHIFT_VAR}, 0px) 0; }\n\tto { translate: 0 0; }`,
  // From transparent to the container's own opacity: the keyframe it ends on is the opacity it has.
  'so-scroll-fade': `from { opacity: ${SCROLL_FADE_FROM}; }`,
  'so-scroll-scale': `from { scale: ${SCROLL_SCALE_FROM}; }\n\tto { scale: 1; }`
};

const isSlide = (m: ScrollMotion) => m.preset === 'slide-left' || m.preset === 'slide-right';

/**
 * The rules, appended to site.css while some container moves with the scroll: one keyframe for each preset in use, and
 * one rule for each container with its own distance and range. `instrument` is the editor's preview, where a container
 * holds still in Edit.
 */
export function scrollMotionCss(rises: readonly Rise[], instrument: boolean, global = false): string {
  if (!rises.length) return '';
  const editing = instrument ? 'html:not([data-so-editing]) ' : '';
  // A component's own <style> block (`global`, a design converted to code) reaches its elements by their classes, as
  // every rule it holds does, and keeps the keyframes' names as written.
  const g = (sel: string) => (global ? `:global(${sel})` : sel);
  const frames = (name: string) => (global ? `-global-${name}` : name);
  const own = (r: Rise) => `.${r.cls ?? pageNodeClass(r.nodeId)}`;
  const rules = (list: readonly Rise[]) =>
    list.flatMap((r) => {
      const { motion } = r;
      const c = own(r);
      const name = SCROLL_MOTION_KEYFRAMES[motion.preset];
      const vars: string[] = [];
      const before: string[] = [];
      if (motion.preset === 'rise') vars.push(`\t${DISTANCE_VAR}: ${motion.distance}px;`);
      if (isSlide(motion)) {
        // Slide Left starts to the right of its place on a left-to-right page, Slide Right to its left, mirrored on a
        // right-to-left one (a browser without :dir() plays no slide). Rules of their own, so the right-to-left one
        // outweighs the other whatever the rule that plays it.
        const ltr = motion.preset === 'slide-left' ? (motion.distance ?? 0) : -(motion.distance ?? 0);
        before.push(`${g(c)} {\n\t${SHIFT_VAR}: ${ltr}px;\n}`, `${g(`${c}:dir(rtl)`)} {\n\t${SHIFT_VAR}: ${-ltr}px;\n}`);
      }
      return [
        ...before,
        [
          `${g(`${editing}${c}:not(:focus-within, a:focus-within ${c})`)} {`,
          ...vars,
          `\tanimation-name: ${name};`,
          '\tanimation-duration: auto;',
          '\tanimation-timing-function: linear;',
          '\tanimation-fill-mode: backwards;',
          `\tanimation-composition: ${motion.preset === 'fade' ? 'replace' : 'add'};`,
          '\tanimation-timeline: view();',
          `\tanimation-range: entry ${motion.start}% entry ${motion.end}%;`,
          '}'
        ].join('\n')
      ];
    });
  const keyframes = (list: readonly Rise[]) =>
    [...new Set(list.map((r) => SCROLL_MOTION_KEYFRAMES[r.motion.preset]))].map(
      (name) => `@keyframes ${frames(name)} {\n\t${KEYFRAMES[name]}\n}`
    );
  const indent = (lines: string[], tabs: string) => lines.join('\n').replace(/^/gm, tabs);
  const plain = rises.filter((r) => !isSlide(r.motion));
  const slides = rises.filter((r) => isSlide(r.motion));
  const parts: string[] = [];
  if (plain.length) parts.push(indent([...keyframes(plain), ...rules(plain)], '\t\t'));
  if (slides.length)
    parts.push(
      `\t\t${SLIDE_SUPPORTS} {\n${indent(
        [
          // Whatever a slide pushes past the side of the page is clipped there, never scrolled to.
          `${g(`main:has(${slides.map(own).join(', ')})`)} {\n\toverflow-x: clip;\n}`,
          ...keyframes(slides),
          ...rules(slides)
        ],
        '\t\t\t'
      )}\n\t\t}`
    );
  return `/* Scroll motion: containers moving into place as they scroll into view, on screens with scroll-driven animations and without reduced motion. */
${SUPPORTS} {
\t${MOTION} {
${parts.join('\n')}
\t}
}
`;
}

/** The editor's frames start in Edit before the page is drawn, while something moves with the scroll (see preview-frame). */
export { EDIT_HOLD_JS };

/** A scroll motion rule a design converted to code keeps in its own <style> block, as scrollMotionCss wrote it. */
const CONVERTED_RULE = /:global\(\.([A-Za-z0-9_-]+):not\(:focus-within, a:focus-within \.\1\)\)/g;

/**
 * Code converted from a design, as the editor's preview draws it: each scroll motion rule its <style> block kept as
 * written (scrollMotionCss, `global`) holds still in Edit, as the design's own did. The website's copy is the source as
 * it is, with nothing of the editor's; a rule the author has since rewritten is left as they wrote it.
 */
export function withScrollMotionHold(source: string): string {
  return source.replace(
    CONVERTED_RULE,
    (_, c: string) => `:global(html:not([data-so-editing]) .${c}:not(:focus-within, a:focus-within .${c}))`
  );
}
