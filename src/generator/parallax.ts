/**
 * Parallax: a picture drifts inside its frame as the frame crosses the screen, in plain CSS on a scroll-driven
 * animation, so a page served as plain HTML stays plain. The `parallax` style (Subtle or Standard) sets two variables
 * on the frame (PARALLAX_VARS in shared/styles.ts); the rules below move the picture with them.
 *
 * Two frames carry a moving picture, each only where some style anywhere in the project gives that node parallax (see
 * the generator's `parallaxFramed`), so every other image and box is written as before:
 * - An image node is drawn inside a frame (`so-img-frame`) that takes its classes, attributes and every style the
 *   image has, and clips; the <img> inside fills it, cropped and focused as the image's own fit and focus say.
 * - A box with a background image (`so-px`) takes a decorative layer as its first child (`so-px-layer`), clipped to
 *   the box, that paints the picture again beneath the content, with its scrim still over it. While the layer shows,
 *   the box paints no picture of its own (`--so-px-hide`, see background.ts), so the picture is never drawn twice.
 *   Only a picture set to fill the box moves: a tile or a whole picture leaves the layer empty and the box paints it.
 *
 * The timeline is the frame's own, or the box's, never the layer's: a box set to Overflow Hidden is a scroll container
 * of its own, and a layer inside it would be measured against the box, which never scrolls, rather than the page.
 *
 * Everything that moves is inside `@supports (animation-timeline: view())` and a screen whose visitor has not asked for
 * reduced motion. Anywhere else (an older browser, print, reduced motion) the layer is not drawn, the picture inside an
 * image's frame sits at its own size, and the result is the still, framed picture the author set. Only transforms
 * animate; the frame itself, and everything around it, never moves.
 */
import { PARALLAX_PRESETS, PARALLAX_VARS } from '@shared/styles';
import type { ResponsiveStyles } from '@shared/types';
import { PARALLAX_BG_VARS, PARALLAX_HIDE_VAR } from './background';

/** The class of an image's frame, and of the box that carries a moving background, and of that box's layer. */
export const IMAGE_FRAME_CLASS = 'so-img-frame';
export const PARALLAX_HOST_CLASS = 'so-px';
export const PARALLAX_LAYER_CLASS = 'so-px-layer';

const TIMELINE = '--so-px';
const SUPPORTS = '@supports (animation-timeline: view())';
const MOTION = '@media screen and (prefers-reduced-motion: no-preference)';

/** Whether a set of styles turns parallax on at some size, in some range or for some item: Subtle or Standard. */
export function setsParallax(styles: ResponsiveStyles | undefined): boolean {
  if (!styles || typeof styles !== 'object') return false;
  return Object.values(styles).some((props) => {
    const v = !!props && typeof props === 'object' ? props.parallax : undefined;
    return typeof v === 'string' && v.trim() !== 'none' && Object.hasOwn(PARALLAX_PRESETS, v.trim());
  });
}

/** A rule that applies only where pictures move: a screen with scroll-driven animations, without reduced motion. */
export const whereMoving = (rule: string) => `${SUPPORTS} {\n\t${MOTION} {\n${rule.replace(/^/gm, '\t\t')}\n\t}\n}`;

/** The layer a box with a moving background takes as its first child. */
export const parallaxLayerMarkup = (pad: string) => `${pad}<span class="${PARALLAX_LAYER_CLASS}" aria-hidden="true"></span>`;

const none = PARALLAX_PRESETS.none;
const MOVED = `.${IMAGE_FRAME_CLASS} > .so-img, .${IMAGE_FRAME_CLASS} > picture > .so-img, .${PARALLAX_LAYER_CLASS}::before`;

/**
 * The rules, appended to site.css while some node has parallax. Each frame starts its variables still, at no weight,
 * so a frame never takes a preset from a frame around it, and any rule that names it sets its own.
 */
export const PARALLAX_CSS = `/* Parallax: a picture drifting inside its frame, on screens with scroll-driven animations and without reduced motion. */
@property ${PARALLAX_HIDE_VAR} {
\tsyntax: '*';
\tinherits: false;
}
:where(.${IMAGE_FRAME_CLASS}, .${PARALLAX_HOST_CLASS}) {
\t${PARALLAX_VARS.shift}: ${none.shift};
\t${PARALLAX_VARS.scale}: ${none.scale};
}
:where(.${PARALLAX_HOST_CLASS}) {
\t${PARALLAX_BG_VARS.image}: none;
\t${PARALLAX_BG_VARS.scrim}: none;
}
:where(.${IMAGE_FRAME_CLASS}) {
\tdisplay: block;
\twidth: 100%;
\tmax-width: 100%;
\toverflow: clip;
\tobject-fit: cover;
}
.${IMAGE_FRAME_CLASS} > .so-img, .${IMAGE_FRAME_CLASS} > picture > .so-img {
\tdisplay: block;
\twidth: 100%;
\theight: 100%;
\tmin-height: inherit;
\tmax-width: none;
\tmax-height: inherit;
\tmargin: 0;
\tborder: 0;
\tborder-radius: 0;
\tbox-shadow: none;
\topacity: 1;
\tobject-fit: inherit;
\tobject-position: inherit;
}
.${PARALLAX_LAYER_CLASS} {
\tdisplay: none;
}
@keyframes so-parallax {
\tfrom { transform: translateY(calc(-1 * var(${PARALLAX_VARS.shift}, 0%))) scale(var(${PARALLAX_VARS.scale}, 1)); }
\tto { transform: translateY(var(${PARALLAX_VARS.shift}, 0%)) scale(var(${PARALLAX_VARS.scale}, 1)); }
}
${SUPPORTS} {
\t${MOTION} {
\t\t:where(.${PARALLAX_HOST_CLASS}) {
\t\t\tposition: relative;
\t\t\tisolation: isolate;
\t\t\t${PARALLAX_HIDE_VAR}: none;
\t\t}
\t\t.${IMAGE_FRAME_CLASS}, .${PARALLAX_HOST_CLASS} {
\t\t\tview-timeline: ${TIMELINE} block;
\t\t}
\t\t.${PARALLAX_LAYER_CLASS} {
\t\t\tdisplay: block;
\t\t\tposition: absolute;
\t\t\tinset: 0;
\t\t\tz-index: -1;
\t\t\toverflow: clip;
\t\t\tborder-radius: inherit;
\t\t\tpointer-events: none;
\t\t}
\t\t.${PARALLAX_LAYER_CLASS}::before, .${PARALLAX_LAYER_CLASS}::after {
\t\t\tcontent: '';
\t\t\tposition: absolute;
\t\t\tinset: 0;
\t\t}
\t\t.${PARALLAX_LAYER_CLASS}::before {
\t\t\tbackground: var(${PARALLAX_BG_VARS.image}, none) var(${PARALLAX_BG_VARS.position}, 50% 50%) / cover no-repeat;
\t\t}
\t\t.${PARALLAX_LAYER_CLASS}::after {
\t\t\tbackground: var(${PARALLAX_BG_VARS.scrim}, none) no-repeat;
\t\t}
\t\t${MOVED} {
\t\t\tanimation: so-parallax linear both;
\t\t\tanimation-timeline: ${TIMELINE};
\t\t\tanimation-range: cover 0% cover 100%;
\t\t}
\t}
}
`;
