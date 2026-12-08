/**
 * Scroll motion (#5051, shared/scroll-motion.ts): a page's container rising into place as it scrolls into view, and
 * sinking back as it scrolls out again, in plain CSS on a view timeline, so a page served as plain HTML stays plain
 * and the markup is the page's own: each container is reached by the class every page node carries (pageNodeClass),
 * and a site where nothing rises gets not one rule more.
 *
 * Only `translate` moves, and it is added to the container's own shift (`animation-composition: add`), so a shift the
 * author set holds and nothing around it moves: the page keeps its layout, and the container keeps its opacity, so its
 * content is always there to read. It starts below its place and ends in it; once its entry is over it simply sits
 * where the author put it.
 *
 * Everything that moves is inside `@supports` for the view timeline, its entry range and additive composition, and a
 * screen whose visitor has not asked for reduced motion. Anywhere else (an older browser, print, reduced motion) the
 * container sits still where the author put it. It holds still too while it holds the keyboard's focus, or the card
 * link wrapped around it does, so what a visitor is tabbing through never moves under them, and, in the editor's
 * preview only, in Edit (`html[data-so-editing]`), so what the author is selecting stays put.
 */
import type { ProjectState } from '@shared/types';
import { isAppearPreset } from '@shared/types';
import { isScrollMotion, pageContainers, type ScrollMotion } from '@shared/scroll-motion';
import { pageNodeClass } from '@shared/component-names';
import { EDITOR_FRAME_NAME } from '@shared/preview-frame';

/** A page's container that rises, and how. */
export interface Rise {
  nodeId: string;
  motion: ScrollMotion;
}

/**
 * Every container of the site's pages that rises, in a fixed order (by page, then node). One with an explicit entrance
 * enters instead, as a project edited by hand to have both says; one that holds a malformed value, or sits where scroll
 * motion can't reach (see pageContainers), stays still.
 */
export function siteRises(state: ProjectState): Rise[] {
  const out: Rise[] = [];
  for (const pageId of Object.keys(state.pages).sort()) {
    const page = state.pages[pageId];
    if (!page) continue;
    const reached = pageContainers(page);
    for (const nodeId of [...reached].sort()) {
      const n = page.nodes[nodeId];
      if (n?.kind !== 'element' || isAppearPreset(n.appear) || !isScrollMotion(n.scrollMotion)) continue;
      out.push({ nodeId, motion: n.scrollMotion });
    }
  }
  return out;
}

const SUPPORTS = '@supports (animation-timeline: view()) and (animation-range: entry 0% entry 100%) and (animation-composition: add)';
const MOTION = '@media screen and (prefers-reduced-motion: no-preference)';
const KEYFRAMES = 'so-scroll-rise';
const DISTANCE_VAR = '--so-rise-distance';
/** The runtime's link around a card with an action (runtime-files.ts), which takes focus for the card it wraps. */
const ACTION_CLASS = 'so-action';

/**
 * The rules, appended to site.css while some container rises: one keyframe, and one rule for each container with its
 * own distance and range. `instrument` is the editor's preview, where a container holds still in Edit.
 */
export function scrollMotionCss(rises: readonly Rise[], instrument: boolean): string {
  if (!rises.length) return '';
  const editing = instrument ? 'html:not([data-so-editing]) ' : '';
  const rules = rises.map(({ nodeId, motion }) => {
    const c = `.${pageNodeClass(nodeId)}`;
    return [
      `${editing}${c}:not(:focus-within, .${ACTION_CLASS}:focus-within > ${c}) {`,
      `\t${DISTANCE_VAR}: ${motion.distance}px;`,
      `\tanimation-name: ${KEYFRAMES};`,
      '\tanimation-duration: auto;',
      '\tanimation-timing-function: linear;',
      '\tanimation-fill-mode: backwards;',
      '\tanimation-composition: add;',
      '\tanimation-timeline: view();',
      `\tanimation-range: entry ${motion.start}% entry ${motion.end}%;`,
      '}'
    ].join('\n');
  });
  const body = [
    `@keyframes ${KEYFRAMES} {`,
    `\tfrom { translate: 0 var(${DISTANCE_VAR}, 0px); }`,
    '\tto { translate: 0 0; }',
    '}',
    ...rules
  ]
    .join('\n')
    .replace(/^/gm, '\t\t');
  return `/* Scroll motion: containers rising into place as they scroll into view, on screens with scroll-driven animations and without reduced motion. */
${SUPPORTS} {
\t${MOTION} {
${body}
\t}
}
`;
}

/**
 * A classic script for the head of the editor's preview while something rises: in the editor's own frames the page
 * starts in Edit (`data-so-editing`) before any of it is drawn, as the preview bridge starts it once it loads, after
 * the page has mounted. So a container never paints risen in Edit for the frames before the bridge arrives. A page
 * opened on its own, or in a live guest's viewer, has no bridge and no editor name, and rises as on the website.
 */
export const EDIT_HOLD_JS = `if (${EDITOR_FRAME_NAME}.test(window.name)) document.documentElement.setAttribute("data-so-editing", "");`;
