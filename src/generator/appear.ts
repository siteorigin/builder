import type { AppearPreset, ComponentDefinition, MotionSpeed, NodeTree, OwnerRef, ProjectState } from '@shared/types';
import {
  APPEAR_PRESETS,
  IMAGE_APPEAR_PRESETS,
  REVEAL_EDGES,
  TEXT_APPEAR_PRESETS,
  isAppearPreset,
  isImageAppearPreset,
  revealPreset,
  type RevealEdge
} from '@shared/types';
import { showsPart } from '@shared/page-shell';
import { effectiveMotion } from '@catalogue/motion';
import { hasArchivePages, hasDetailPages, siteEntries } from '@shared/collections';
import { archivePages, hasArchiveLayout } from '@shared/archives';
import { derived, isTracked } from './cache';
import { perRun } from './structured-data';
import { staticPageIds } from './static-pages';
import { entranceCapable } from '@engine/tree';
import { showsWords } from '@engine/schema';
import { resolveEntrance } from '@engine/entrance';

/**
 * Entrances: a section or container with an `appear` preset fades, lifts or scales in the first time it scrolls into
 * view, an image that settles in fades in while it eases to its size inside its own frame (or reveals, uncovering from
 * one edge within it), and a heading with `words` brings its words in one after another, or with `lines` its lines,
 * each rising out of its own line. The markup only names the preset (`data-appear`); a site that uses one also
 * gets a small observer, started by its layout, and the rules below in its site stylesheet. Content is never hidden until the observer arms it, so a
 * page without JavaScript (or before it runs), a printout, a visitor who asks for reduced motion and the editor's
 * Edit mode all show everything as designed. A site without entrances gets none of it.
 *
 * The preset is the one engine/entrance.ts resolves: a node's own, its design's, or for a top-level section of a page
 * or collection layout, the site's motion style (see siteEntrances), whose speed sets how quickly every entrance
 * plays.
 */

export const APPEAR_FILE = 'appear.js';

/** How long an image in view waits for its picture before it simply shows (a slow or failed source), in ms. */
const IMAGE_WAIT_MS = 2500;
/** How long a heading in view waits for the page's fonts before it simply shows, in ms: its lines are theirs. */
const FONT_WAIT_MS = 2500;

/** The longest stagger, in steps: later items that enter together start with the last of them. */
export const MAX_STAGGER = 4;
/** The longest an entrance waits (`data-appear-delay`), in steps, and the most it waits in all, its stagger included. */
export const MAX_DELAY = 3;
export const MAX_STEP = 6;
/** A heading's words: the most time between one word and the next, and the most from its first word to its last. */
const WORD_GAP_MS = 70;
const WORD_SPREAD_MS = 350;
/** A heading's lines: the same (each rises at the site's speed, as other entrances play). */
const LINE_GAP_MS = 110;
const LINE_SPREAD_MS = 350;
/** How far, in CSS px, a word may sit from where it was written before splitting would show: subpixel rounding only. */
const LINE_SLACK = 0.5;

/** How long an entrance takes (at the site's speed), and how a reveal moves: slow off the edge and slow into place. */
const DURATION = 'var(--so-appear-duration)';
const REVEAL_EASE = 'cubic-bezier(0.65, 0, 0.35, 1)';

/** Where a reveal's <picture> starts (off the frame past its edge), and the <img> inside it (as far the other way). */
const REVEAL_FROM: Record<RevealEdge, [string, string]> = {
  bottom: ['translateY(100%)', 'translateY(-100%)'],
  top: ['translateY(-100%)', 'translateY(100%)'],
  left: ['translateX(-100%)', 'translateX(100%)'],
  right: ['translateX(100%)', 'translateX(-100%)']
};

/** A reveal's movements, edge by edge: its <picture> slides in while the <img> slides out of it, so the photo holds still. */
const REVEAL_KEYFRAMES = REVEAL_EDGES.map((edge) => {
  const [mask, image] = REVEAL_FROM[edge];
  return `@keyframes so-appear-mask-${edge} { from { transform: ${mask}; } }
@keyframes so-appear-reveal-${edge} { from { transform: ${image}; } }
@keyframes so-appear-reveal-${edge}-settle { from { transform: ${image} scale(1.03); } }`;
}).join('\n');

/** The rules that play them, the <picture>'s and the <img>'s on one curve and with one delay. */
function revealRules(): string {
  const running = (preset: string) => `.so-img-frame > picture > [data-appear="${preset}"][data-appear-state="running"]`;
  const rules = REVEAL_EDGES.flatMap((edge) =>
    [false, true].map((settle) => {
      const preset = revealPreset(edge, settle);
      return `  ${running(preset)} { animation-name: so-appear-reveal-${edge}${settle ? '-settle' : ''}; animation-timing-function: ${REVEAL_EASE}; }
  .so-img-frame > picture:has(> [data-appear="${preset}"][data-appear-state="running"]) { animation: so-appear-mask-${edge} ${DURATION} ${REVEAL_EASE} backwards; }`;
    })
  );
  // The <picture> starts with its picture's stagger, so the photo stays covered until it does.
  const steps = Array.from(
    { length: MAX_STEP },
    (_, i) =>
      `  .so-img-frame > picture:has(> [data-appear-state="running"][data-appear-step="${i + 1}"]) { animation-delay: calc(var(--so-appear-step) * ${i + 1}); }`
  );
  return [...rules, ...steps].join('\n');
}

/**
 * How long an entrance plays, and how much later each step of a staggered list starts than the one before, at each
 * of the site's speeds (in milliseconds). Standard is the presets' own timing; the others keep its proportions.
 */
export const APPEAR_TIMING: Readonly<Record<MotionSpeed, { duration: number; step: number }>> = {
  brisk: { duration: 400, step: 60 },
  standard: { duration: 600, step: 90 },
  leisurely: { duration: 800, step: 120 }
};

/**
 * The rules, appended to site.css, at the site's speed: its duration and stagger step are the custom properties
 * `--so-appear-duration` and `--so-appear-step` on the root. Each rule applies only to an element the observer has
 * armed, and only on a screen whose visitor has not asked for reduced motion, so in print and with reduced motion
 * nothing here matches at all.
 * Waiting holds the element transparent with a paused animation of its own (an animation, so no rule of the design
 * can show it early), without moving the box the observer watches; coming in starts the entrance afresh, after its
 * stagger delay. (Delaying the waiting animation itself would send it back to before its start, which ends it.) Lift
 * and scale animate `transform`, which the editor's own shift, scale and turn styles (`translate`, `scale`, `rotate`)
 * never use, so a moved card lands where it was placed. A transform stack of the design's own (#4600) is: those two
 * entrances add theirs to it, ending on nothing added, so a turned or flipped card keeps its turn throughout instead of
 * starting flat (a card turned away, its back face hidden, would otherwise flash in face on). Keyboard focus inside shows an element at once. A heading
 * whose words the observer split (`data-appear-words`) does not fade itself: each word rises and fades in after its own
 * delay, as an inline block (a transform needs one) only while it does, so the heading lays out as written before and
 * after. One whose lines the observer set apart (`data-appear-lines`) holds each line in a block of its own, as tall as
 * the line, that clips it (its mask, `data-so-line`, reaching past the line by as much as the font itself does, which
 * the observer measures, and a little more for the ink), while the line inside rises from just below that edge.
 *
 * An image that enters sits in a frame (SoImage's <span class="so-img so-img-frame">, whose own rules lay it out
 * wherever SoImage draws it), which takes the image's place, size and styles, while the <picture> inside fills it and
 * the image fills that. The frame never moves and clips what does at its corners, so the box holds and so does its
 * crop. Settling in, the image scales towards its size. Revealing, the <picture> slides in from past an edge while the
 * image inside it slides out by exactly as much, on the same curve, so the photo holds still and only the edge of
 * what shows moves: two transforms, which browsers run off the main thread, where an animated clip-path is redrawn
 * on every frame. A reveal does not fade: the covered picture is hidden until the edge passes it.
 */
export function appearCss(speed: MotionSpeed = 'standard'): string {
  return `/* Entrances (runtime/${APPEAR_FILE}): only what that script arms, only on screens and without reduced motion. */
${appearTimingCss(speed)}
@keyframes so-appear-wait { from, to { opacity: 0; } }
@keyframes so-appear-fade { from { opacity: 0; } }
@keyframes so-appear-lift { from { transform: translateY(1.25rem); } to { transform: translateY(0); } }
@keyframes so-appear-drop { from { transform: translateY(-1.25rem); } to { transform: translateY(0); } }
@keyframes so-appear-scale { from { transform: scale(0.96); } to { transform: scale(1); } }
@keyframes so-appear-settle { from { transform: scale(1.03); } }
${REVEAL_KEYFRAMES}
@keyframes so-appear-word { from { opacity: 0; transform: translateY(0.75rem); } }
@keyframes so-appear-line { from { transform: translateY(calc(100% + 0.2em + var(--so-line-top, 0px) + var(--so-line-bottom, 0px))); } }
@media screen and (prefers-reduced-motion: no-preference) {
  [data-appear][data-appear-state="waiting"]:not(:focus-within) { animation: so-appear-wait 1s paused both; }
  [data-appear][data-appear-state="running"]:not(:focus-within) { animation: so-appear-fade var(--so-appear-duration) cubic-bezier(0.22, 1, 0.36, 1) backwards; }
  [data-appear="lift"][data-appear-state="running"]:not(:focus-within) { animation-name: so-appear-fade, so-appear-lift; animation-composition: replace, add; }
  [data-appear="lift"][data-appear-from="above"][data-appear-state="running"]:not(:focus-within) { animation-name: so-appear-fade, so-appear-drop; }
  [data-appear="scale-subtle"][data-appear-state="running"]:not(:focus-within) { animation-name: so-appear-fade, so-appear-scale; animation-composition: replace, add; }
  .so-img-frame > picture > [data-appear="settle"][data-appear-state="running"] { animation-name: so-appear-fade, so-appear-settle; }
${Array.from({ length: MAX_STEP }, (_, i) => `  [data-appear][data-appear-state="running"][data-appear-step="${i + 1}"] { animation-delay: calc(var(--so-appear-step) * ${i + 1}); }`).join('\n')}
  [data-appear-words][data-appear-state] [data-so-word] { display: inline-block; }
  [data-appear-words][data-appear-state="running"]:not(:focus-within) { animation: none; }
  [data-appear-words][data-appear-state="running"]:not(:focus-within) [data-so-word] { animation: so-appear-word 0.5s cubic-bezier(0.22, 1, 0.36, 1) var(--so-word-delay, 0ms) backwards; }
  [data-appear-lines][data-appear-state] [data-so-line], [data-appear-lines][data-appear-state] [data-so-line] > span { display: block; }
  [data-appear-lines][data-appear-state="running"]:not(:focus-within) { animation: none; }
  [data-appear-lines][data-appear-state="running"]:not(:focus-within) [data-so-line] { clip-path: inset(calc(-0.1em - var(--so-line-top, 0px)) -1em calc(-0.1em - var(--so-line-bottom, 0px)) -1em); }
  [data-appear-lines][data-appear-state="running"]:not(:focus-within) [data-so-line] > span { animation: so-appear-line ${DURATION} cubic-bezier(0.22, 1, 0.36, 1) var(--so-line-delay, 0ms) backwards; }
${revealRules()}
}
`;
}

/**
 * The site's speed on the root: how long an entrance plays (`--so-appear-duration`) and how much later each step of a
 * staggered list starts (`--so-appear-step`). The entrances' rules and the motion helpers' (motion.ts) both read them.
 */
export function appearTimingCss(speed: MotionSpeed = 'standard'): string {
  const { duration, step } = APPEAR_TIMING[speed] ?? APPEAR_TIMING.standard;
  return `:root { --so-appear-duration: ${duration}ms; --so-appear-step: ${step}ms; }`;
}

/** The site's speed, its own or its theme's (standard while it has neither). */
export function siteMotionSpeed(state: ProjectState): MotionSpeed {
  return once(state, 'appearSpeed', (s) => effectiveMotion(s)?.speed ?? 'standard');
}

/** The entrance rules at the site's speed. */
export function siteAppearCss(state: ProjectState): string {
  return appearCss(siteMotionSpeed(state));
}

/**
 * Worked out once per state in a cached run (`derived`, which follows what it read), and once per run without a
 * cache.
 */
function once<T>(state: ProjectState, name: string, compute: (state: ProjectState) => T): T {
  return isTracked(state) ? derived(state, name, compute) : perRun(state, name, compute);
}

/**
 * The entrance each top-level section of a page, or of a collection's entry or archive layout (`template`, `archive`),
 * takes from the site's motion style, by node ID: only those whose entrance comes from the site (engine/entrance.ts),
 * never one a section or its design chooses, `none` included. A page served as plain HTML takes none: motion from the
 * site's style alone never costs a page its plain HTML (static-pages.ts reads only the entrances sections and designs
 * choose), so its sections simply show. Entry and archive pages are never plain HTML. The markup, the observer's gate
 * (usesAppear) and the plain-HTML check all answer from this and the same resolver.
 */
export function siteEntrances(state: ProjectState, owner: OwnerRef): Readonly<Record<string, AppearPreset>> {
  if (owner.kind !== 'page' && owner.kind !== 'template' && owner.kind !== 'archive') return {};
  return once(state, `siteEntrances:${owner.kind}:${owner.id}`, (s) => ownerSiteEntrances(s, owner));
}

function ownerSiteEntrances(state: ProjectState, owner: OwnerRef): Record<string, AppearPreset> {
  const motion = effectiveMotion(state);
  if (!motion || motion.entrance === 'none') return {};
  const tree = siteMotionTree(state, owner);
  if (!tree) return {};
  // The pages served as plain HTML are decided without asking this, so nothing here can change which they are.
  if (owner.kind === 'page' && once(state, 'staticPageIds', staticPageIds).includes(owner.id)) return {};
  const out: Record<string, AppearPreset> = {};
  for (const id of Array.isArray(tree.rootIds) ? tree.rootIds : []) {
    const resolved = resolveEntrance(state, owner, id);
    if (resolved.source === 'site' && resolved.preset) out[id] = resolved.preset;
  }
  return out;
}

/** The page, or the collection's entry or archive layout, `owner` names, when it is there. */
function siteMotionTree(state: ProjectState, owner: OwnerRef): NodeTree | undefined {
  if (owner.kind === 'page') return Object.hasOwn(state.pages, owner.id) ? state.pages[owner.id] : undefined;
  const settings = Object.hasOwn(state.collections ?? {}, owner.id) ? state.collections[owner.id]?.settings : undefined;
  const tree = owner.kind === 'template' ? settings?.template : owner.kind === 'archive' ? settings?.archiveTemplate : undefined;
  return tree && typeof tree === 'object' ? tree : undefined;
}

/** Whether any top-level section of `owner` takes its entrance from the site's motion style. */
const takesSiteEntrance = (state: ProjectState, owner: OwnerRef): boolean => Object.keys(siteEntrances(state, owner)).length > 0;

/**
 * The words of a heading, as the entrance observer and the motion helpers (motion.ts) split them: where a line may
 * break between words, and the heading's text when it is one run of text. Plain portable source.
 */
export const HEADING_WORDS_JS = `/** Where a line may break between words: every space but those that keep words together (no-break spaces). */
const WORD = /[^\\t\\n\\f\\r \\u1680\\u2000-\\u2006\\u2008-\\u200a\\u205f\\u3000]+/g;

/**
 * The heading's text, when it is one run of text (or one inside a <time> it holds alone): a heading holding anything
 * else (a link, emphasis) comes in whole. So does text the page shows only while something holds (Svelte marks such a
 * block with comments around it), which the page may take away and replace while the words come in. A heading the
 * page was served with (\`served\`) may end in the one empty comment the server writes after an element's content when
 * code chooses the element's tag (<svelte:element>, as a theme's heading does): it marks no block, and stays where it
 * is, after the words. Anywhere else an empty comment anchors a block Svelte built in the browser, so it counts.
 */
function headingText(el, served) {
	let host = el;
	for (let depth = 0; depth < 2; depth++) {
		const children = [...host.childNodes];
		const last = children[children.length - 1];
		if (served && depth === 0 && children.length > 1 && last.nodeType === Node.COMMENT_NODE && last.nodeValue === '') children.pop();
		if (children.some((n) => n.nodeType === Node.COMMENT_NODE)) return null;
		const parts = children.filter((n) => n.nodeType === Node.ELEMENT_NODE || (n.nodeType === Node.TEXT_NODE && n.nodeValue.trim()));
		if (parts.length !== 1) return null;
		const [only] = parts;
		if (only.nodeType === Node.TEXT_NODE) return only;
		if (only.localName !== 'time') return null;
		host = only;
	}
	return null;
}`;

/**
 * The observer, as plain portable source. The editor's variant (`instrument`) also waits for Preview: in Edit it arms
 * nothing and shows everything, and each return to Preview measures the page afresh, as a visitor arriving would.
 */
export function appearJs(instrument = false): string {
  const active = instrument
    ? `motion.matches && !!window.__siteoriginBridge && !document.documentElement.hasAttribute('data-so-editing')`
    : 'motion.matches';
  // The entrances around a heading whose words wait for them: the editor's replays (#3500) too.
  const running = instrument ? `'[data-appear-state="running"], [data-so-replay]'` : `'[data-appear-state="running"]'`;
  const watchMode = instrument
    ? `
	// The editor's Edit mode shows every element as designed; Preview plays the entrances as visitors see them.
	const mode = new MutationObserver(update);
	mode.observe(document.documentElement, { attributes: true, attributeFilter: ['data-so-editing'] });
	// The editor replays an entrance (its Inspector's Replay): this lets go of the elements it names, waiting, coming in
	// or loading, and never arms them again while it watches this page. Anything around them it holds back lets go too,
	// so the replay shows; one it has yet to measure keeps its own entrance.
	const release = (e) => {
		for (const el of Array.isArray(e.detail) ? e.detail : []) {
			checked.add(el);
			for (let at = el; at && at !== document.documentElement; at = at.parentElement) if (marked.has(at)) clear(at);
			// A heading's words inside wait out the replay's stagger delay, as they would the entrance's.
			starts.set(el, performance.now() + (Number(el.getAttribute('data-so-replay-step')) || 0) * stepMs());
		}
	};
	document.addEventListener('so-appear-release', release);`
    : '';
  return `// Generated by SiteOrigin Builder. Do not edit: changes are overwritten.
/**
 * Entrances: an element marked data-appear (fade, lift or scale-subtle, settle or a reveal for an image) that is still below
 * the screen when the page starts comes in the first time it scrolls into view. An image comes in once it has loaded
 * (its loading is the browser's, as ever); one that fails to load, or takes too long, simply shows. Everything shows without this script, in print and for
 * visitors who ask for reduced motion: the site's stylesheet only animates what this script arms (data-appear-state),
 * and only on screens where motion is welcome. Items of a list marked data-appear-stagger (with the item's ID) that
 * come into view together start one after another, each list counting its own. The attribute names the list, then
 * after a space the item. An entrance marked data-appear-delay waits that many steps more (its place in a list
 * included, up to a limit), and a lift marked data-appear-from="above" comes down rather than up. A heading marked
 * data-appear="words" brings its words in one after another: its text is split into words only while they come in,
 * and only where that moves nothing (see split). One marked data-appear="lines" brings its lines up one after another,
 * each out of its own line, found once the page's fonts have loaded and only where setting them apart moves nothing
 * (see splitLines); otherwise its words come in.
 */
const PRESETS = [${[...APPEAR_PRESETS, ...IMAGE_APPEAR_PRESETS, ...TEXT_APPEAR_PRESETS].map((p) => `'${p}'`).join(', ')}];
/**
 * How much later each step of a staggered list starts than the one before, in ms: the site's stylesheet sets it at its
 * speed (--so-appear-step), and a page without it takes the standard step.
 */
function stepMs() {
	const raw = getComputedStyle(document.documentElement).getPropertyValue('--so-appear-step').trim();
	const set = parseFloat(raw) * (/[^m]s$/.test(raw) ? 1000 : 1);
	return Number.isFinite(set) && set >= 0 ? set : ${APPEAR_TIMING.standard.step};
}
/** How many steps an entrance waits before it starts (data-appear-delay, 1 to ${MAX_DELAY}): none for anything else. */
function waits(el) {
	const n = Number(el.getAttribute('data-appear-delay'));
	return Number.isInteger(n) && n > 0 ? Math.min(n, ${MAX_DELAY}) : 0;
}
/** Characters that set the direction of a stretch of text, which may run on past the end of a line. */
const BIDI_CONTROL = /[\\u061c\\u200e\\u200f\\u202a-\\u202e\\u2066-\\u2069]/;
/** Letters written right to left: Hebrew, Arabic, Syriac, Thaana, N'Ko and their neighbours (letters only, not their digits). */
const RTL = /(?=\\p{L})[\\u0590-\\u08ff\\ufb1d-\\ufdff\\ufe70-\\ufefc\\u{10800}-\\u{10fff}\\u{1e800}-\\u{1efff}]/u;
const RTL_ALL = new RegExp(RTL.source, 'gu');
${HEADING_WORDS_JS}

/** Starts watching the page, and gives back what stops it. */
export function observeAppear() {
	if (typeof IntersectionObserver !== 'function' || typeof MutationObserver !== 'function' || typeof matchMedia !== 'function') return () => {};
	// The stylesheet keeps printouts whole on its own, so only the visitor's wish for less motion stops this.
	const motion = matchMedia('(prefers-reduced-motion: no-preference)');
	// The headings the page was served with, as the server wrote them, before anything was built in the browser (one
	// may take its word reveal later, from the page's own script).
	const served = new WeakSet(document.querySelectorAll('h1, h2, h3, h4, h5, h6, [data-appear]'));
	// Every element this script has marked, waiting or coming in, so it can always let go of it, attached or not.
	const marked = new Set();
	let checked = new WeakSet();
	// Images seen in view whose picture has not loaded yet, each with the time it gives up waiting and simply shows:
	// each comes in when it loads while still in view (inView, kept from the observer's own reports).
	const loading = new Set();
	const inView = new Set();
	const limits = new Map();
	let pending = [];
	let timer = 0;
	let on = false;
	// Headings whose words are coming in, each with the page's own text it took out and what stands in for it.
	const runs = new Map();
	// When each entrance coming in starts to show (after its place in a list), so words inside one wait for it.
	const starts = new WeakMap();
	// Headings that came into view while the page's fonts were still loading: lines are only found once the fonts that
	// draw them are in, or the heading would be split where they no longer fall.
	const fontWait = new Set();
	// The size each heading whose lines are coming in had when they were set apart (from its first report here): one
	// that changes width (its column did) or height (a line no longer fits its mask: a font swapped in) shows whole.
	const widths = typeof ResizeObserver === 'function'
		? new ResizeObserver((entries) => {
				for (const e of entries) {
					const run = runs.get(e.target);
					if (!run || !run.lines) continue;
					const { width, height } = e.contentRect;
					if (!run.size) run.size = { width, height };
					else if (width !== run.size.width || height !== run.size.height) clear(e.target);
				}
			})
		: null;
	// The page's own text goes back where it was (unless the page has replaced what stood there), so the heading is as
	// it was written, and the page's updates to that text (a list item changed) show in it again.
	const unsplit = (el) => {
		const run = runs.get(el);
		if (!run) return;
		runs.delete(el);
		run.watch.disconnect();
		clearTimeout(run.timer);
		if (widths) widths.unobserve(el);
		el.removeAttribute('data-appear-words');
		el.removeAttribute('data-appear-lines');
		const first = run.nodes.find((n) => n.parentNode === run.parent);
		if (first && !run.text.parentNode) run.parent.insertBefore(run.text, first);
		for (const n of run.nodes) if (n.parentNode === run.parent) n.remove();
	};
	/**
	 * Splits a heading's words, each starting \`start\` ms in plus its place in turn, or leaves it whole (to fade in as
	 * one) and says so. Each word is measured where it is written first, and again once split: a heading whose words
	 * would move (a word broken across lines, text that mixes directions, a script written without spaces) stays whole,
	 * so splitting never changes how a heading wraps or reads. The words stay the heading's own text, so its name to
	 * assistive technology is the same.
	 */
	const split = (el, start) => {
		const text = headingText(el, served.has(el));
		if (!text) return false;
		const value = text.nodeValue;
		const words = [...value.matchAll(WORD)].map((m) => [m.index, m.index + m[0].length]);
		if (words.length < 2) return false;
		const range = document.createRange();
		const before = words.map(([a, b]) => {
			range.setStart(text, a);
			range.setEnd(text, b);
			return range.getClientRects();
		});
		if (before.some((rects) => rects.length !== 1)) return false;
		const nodes = [];
		const spans = [];
		let at = 0;
		for (const [a, b] of words) {
			if (a > at) nodes.push(document.createTextNode(value.slice(at, a)));
			const span = document.createElement('span');
			span.setAttribute('data-so-word', '');
			span.textContent = value.slice(a, b);
			nodes.push(span);
			spans.push(span);
			at = b;
		}
		if (at < value.length) nodes.push(document.createTextNode(value.slice(at)));
		const parent = text.parentNode;
		const run = { text, parent, nodes, spans, watch: new MutationObserver(() => clear(el)), timer: 0 };
		runs.set(el, run);
		text.before(...nodes);
		text.remove();
		el.setAttribute('data-appear-words', '');
		const moved = spans.some((span, i) => {
			const was = before[i][0];
			const now = span.getBoundingClientRect();
			return Math.abs(was.left - now.left) > 1 || Math.abs(was.right - now.right) > 1 || Math.abs(was.top + was.bottom - now.top - now.bottom) / 2 > was.height / 2;
		});
		if (moved) {
			unsplit(el);
			return false;
		}
		const gap = Math.min(${WORD_GAP_MS}, ${WORD_SPREAD_MS} / (spans.length - 1));
		spans.forEach((span, i) => span.style.setProperty('--so-word-delay', Math.round(start + i * gap) + 'ms'));
		// The page changing the text while its words come in (a list item updated) ends the entrance, showing the change.
		run.watch.observe(text, { characterData: true });
		// However its animations end (or never start), the heading is whole again soon after its last word.
		run.timer = setTimeout(() => clear(el), start + ${WORD_SPREAD_MS} + 2000);
		return true;
	};
	/**
	 * Sets a heading's lines apart, each starting \`start\` ms in plus its place in turn, or brings its words in instead
	 * (see split) and says whether either split it. Lines are read from the heading as the page drew it: each word is
	 * measured where it is written, and words are grouped by the row they sit on, in the order they are read, so a
	 * right-to-left heading's lines are found as a left-to-right one's are. Each line then goes in a block of its own
	 * (the mask, and the line inside it that rises) and every word is measured again: a heading whose words or box
	 * moved at all (justified text, an indented first line, bidirectional text whose order depends on its neighbours
	 * across a line break) is put back as it was and comes in word by word, so setting lines apart never changes how a
	 * heading wraps or reads. The lines stay the heading's own text, so its name to assistive technology is the same.
	 */
	const splitLines = (el, start) => {
		const text = headingText(el, served.has(el));
		if (!text) return false;
		const value = text.nodeValue;
		const words = [...value.matchAll(WORD)].map((m) => [m.index, m.index + m[0].length]);
		if (!words.length) return false;
		// Text whose order across a line break depends on its neighbours (both directions, or directional controls), or
		// lines that run down the page, comes in word by word: a line on its own could read differently.
		const look = getComputedStyle(text.parentNode);
		const rtl = look.direction === 'rtl';
		const against = rtl ? /\\p{L}/u.test(value.replace(RTL_ALL, '')) : RTL.test(value);
		if (against || BIDI_CONTROL.test(value) || look.writingMode !== 'horizontal-tb') return split(el, start);
		const range = document.createRange();
		const rectsOf = (node, a, b) => {
			range.setStart(node, a);
			range.setEnd(node, b);
			return range.getClientRects();
		};
		const before = words.map(([a, b]) => rectsOf(text, a, b));
		// A word broken across lines has no one line to rise with.
		if (before.some((rects) => rects.length !== 1)) return split(el, start);
		// Rows from the top down: a word starts the next when its middle sits below the row so far, or (lines set tighter
		// than the font) when it goes back to where lines start instead of on from the word before.
		const rows = [];
		for (let i = 0; i < words.length; i++) {
			const r = before[i][0];
			const row = rows[rows.length - 1];
			const middle = (r.top + r.bottom) / 2;
			const back = i > 0 && (rtl ? r.right > before[i - 1][0].right + ${LINE_SLACK} : r.left < before[i - 1][0].left - ${LINE_SLACK});
			if (row && middle < row.top) return split(el, start);
			if (row && middle < row.bottom && !back) {
				row.top = Math.min(row.top, r.top);
				row.bottom = Math.max(row.bottom, r.bottom);
				continue;
			}
			rows.push({ first: i, top: r.top, bottom: r.bottom });
		}
		const box = el.getBoundingClientRect();
		const ends = rows.map((row, k) => [k ? words[row.first][0] : 0, k + 1 < rows.length ? words[rows[k + 1].first][0] : value.length]);
		const masks = [];
		const inners = [];
		for (const [a, b] of ends) {
			const mask = document.createElement('span');
			mask.setAttribute('data-so-line', '');
			const inner = document.createElement('span');
			inner.textContent = value.slice(a, b);
			mask.append(inner);
			masks.push(mask);
			inners.push(inner);
		}
		const parent = text.parentNode;
		const run = { text, parent, nodes: masks, spans: inners, watch: new MutationObserver(() => clear(el)), timer: 0, lines: true, size: null, fonts: null };
		runs.set(el, run);
		const lines = document.createDocumentFragment();
		for (const mask of masks) lines.appendChild(mask);
		text.before(lines);
		text.remove();
		el.setAttribute('data-appear-lines', '');
		const near = (x, y) => Math.abs(x - y) <= ${LINE_SLACK};
		const now = el.getBoundingClientRect();
		let moved = !near(box.left, now.left) || !near(box.right, now.right) || !near(box.top, now.top) || !near(box.bottom, now.bottom);
		for (let k = 0; k < rows.length && !moved; k++) {
			const node = inners[k].firstChild;
			const from = ends[k][0];
			const last = k + 1 < rows.length ? rows[k + 1].first : words.length;
			for (let i = rows[k].first; i < last && !moved; i++) {
				const rects = rectsOf(node, words[i][0] - from, words[i][1] - from);
				const was = before[i][0];
				moved = rects.length !== 1 || !near(was.left, rects[0].left) || !near(was.right, rects[0].right) || !near(was.top, rects[0].top) || !near(was.bottom, rects[0].bottom);
			}
		}
		if (moved) {
			unsplit(el);
			return split(el, start);
		}
		const gap = rows.length > 1 ? Math.min(${LINE_GAP_MS}, ${LINE_SPREAD_MS} / (rows.length - 1)) : 0;
		masks.forEach((mask, k) => {
			// How far the font reaches past the line above and below (a tight line height), so the mask clips none of it.
			const line = mask.getBoundingClientRect();
			mask.style.setProperty('--so-line-top', Math.max(0, line.top - rows[k].top) + 'px');
			mask.style.setProperty('--so-line-bottom', Math.max(0, rows[k].bottom - line.bottom) + 'px');
			mask.style.setProperty('--so-line-delay', Math.round(start + k * gap) + 'ms');
		});
		run.watch.observe(text, { characterData: true });
		if (widths) widths.observe(el);
		// Fonts the split itself sent for (a rule for the lines' own spans) are not the ones they were found in.
		if (document.fonts && !fontsLoading()) run.fonts = document.fonts.ready;
		run.timer = setTimeout(() => clear(el), start + ${LINE_SPREAD_MS} + ${APPEAR_TIMING.leisurely.duration} + 2000);
		return true;
	};
	/** Splits a heading as its entrance asks, its first word or line \`start\` ms in; anything else comes in whole. */
	const reveal = (el, start) => {
		const preset = el.getAttribute('data-appear');
		if (preset === 'words') split(el, start);
		else if (preset === 'lines') splitLines(el, start);
	};
	const fontsLoading = () => !!document.fonts && document.fonts.status === 'loading';
	// The round of font loading the waiting headings are subscribed to (one subscription each round, however many
	// wait), and whether it has ended. A round can end while another has already begun and kept its promise (fonts
	// asked for as the last ones came in): the fonts are then looked at again a moment later, never at once, which
	// would never let the page draw.
	let ready = null;
	let settled = false;
	let recheck = 0;
	const afterFonts = () => {
		const round = document.fonts.ready;
		if (round !== ready) {
			ready = round;
			settled = false;
			const done = () => {
				if (ready === round) settled = true;
				fontsIn();
			};
			round.then(done, done);
		} else if (settled && !recheck) {
			recheck = setTimeout(() => {
				recheck = 0;
				fontsIn();
			}, 100);
		}
	};
	const holdForFonts = (el) => {
		fontWait.add(el);
		// Fonts that never come (a slow or failed source): it simply shows, as written in the fonts it has. The limit runs
		// from when it first waited, through any later round of fonts, so a page that keeps loading fonts never keeps it
		// hidden for longer.
		if (!limits.has(el)) {
			limits.set(el, setTimeout(() => {
				limits.delete(el);
				if (fontWait.has(el)) clear(el);
			}, ${FONT_WAIT_MS}));
		}
		afterFonts();
	};
	// The fonts are in: each heading that waited on them is watched afresh, so the observer reports where it is now, as
	// for any element it starts watching. One still in view comes in (taking its place among others that come in with
	// it), and one that has left comes in the next time it scrolls into view.
	const fontsIn = () => {
		if (!fontWait.size) return;
		if (fontsLoading()) return afterFonts();
		for (const el of [...fontWait]) {
			fontWait.delete(el);
			io.unobserve(el);
			io.observe(el);
		}
	};
	// Fonts arriving while lines rise wrap the heading anew, so it shows whole: lines that began once the fonts before
	// were in are held to those fonts, so the end of the round they waited for (told late) never ends them.
	const fontsChanged = () => {
		for (const [el, run] of [...runs]) if (run.lines && run.fonts !== document.fonts.ready) clear(el);
	};
	const clear = (el) => {
		marked.delete(el);
		loading.delete(el);
		fontWait.delete(el);
		inView.delete(el);
		clearTimeout(limits.get(el));
		limits.delete(el);
		io.unobserve(el);
		unsplit(el);
		el.removeAttribute('data-appear-state');
		el.removeAttribute('data-appear-step');
	};
	const io = new IntersectionObserver((entries) => {
		// The last report for each element is where it is now.
		const now = new Map(entries.map((e) => [e.target, e.isIntersecting]));
		for (const [el, seen] of now) if (loading.has(el)) seen ? inView.add(el) : inView.delete(el);
		const entering = [...now].filter(([el, seen]) => seen && marked.has(el) && el.getAttribute('data-appear-state') === 'waiting').map(([el]) => el);
		entering.sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
		// How much later each step of a list starts, as the site's stylesheet says at its speed.
		const unit = entering.length ? stepMs() : 0;
		// Each list counts its own steps: a key names its list, then (after a space) its item.
		const lists = new Map();
		for (const el of entering) {
			// Something inside has keyboard focus, or an image's own frame or the link or button around it has: it shows at once.
			if (el.matches(':focus-within') || (el.tagName === 'IMG' && [el.closest('.so-img-frame'), el.closest('a[href], button')].some((around) => around?.matches(':focus-within')))) {
				clear(el);
				continue;
			}
			if (el.tagName === 'IMG') {
				// A picture that failed shows at once, as the browser draws it; one still loading waits for it here.
				if (el.complete && !el.naturalWidth) {
					clear(el);
					continue;
				}
				if (!el.complete) {
					loading.add(el);
					inView.add(el);
					if (!limits.has(el)) limits.set(el, setTimeout(() => loading.has(el) && clear(el), ${IMAGE_WAIT_MS}));
					continue;
				}
			}
			const key = el.getAttribute('data-appear-stagger');
			let step = 0;
			if (key !== null) {
				const at = key.indexOf(' ');
				const list = at < 0 ? key : key.slice(0, at);
				const item = at < 0 ? '' : key.slice(at + 1);
				const items = lists.get(list) ?? [];
				lists.set(list, items);
				if (!items.includes(item)) items.push(item);
				step = Math.min(items.indexOf(item), ${MAX_STAGGER});
			}
			// An entrance that waits (data-appear-delay, in steps) starts that much after its place in a list, all told
			// no more than the longest wait.
			step = Math.min(step + waits(el), ${MAX_STEP});
			// Lines are the fonts': a heading whose fonts are still coming waits for them, unseen, as an image waits for
			// its picture, and is looked at afresh once they are in (see fontsIn).
			const preset = el.getAttribute('data-appear');
			if (preset === 'lines' && fontsLoading()) {
				holdForFonts(el);
				continue;
			}
			// A heading's words or lines start with its place in a list, and never before every entrance around it has
			// started to show (an item further down a list waits out its delay, unseen); one left whole fades in as other
			// entrances do.
			const now = performance.now();
			let wait = step * unit;
			if (preset === 'words' || preset === 'lines') {
				for (let up = el.parentElement && el.parentElement.closest(${running}); up; up = up.parentElement && up.parentElement.closest(${running})) {
					if (starts.has(up)) wait = Math.max(wait, starts.get(up) - now);
				}
			}
			io.unobserve(el);
			if (step) el.setAttribute('data-appear-step', String(step));
			reveal(el, Math.round(wait));
			starts.set(el, now + step * unit);
			el.setAttribute('data-appear-state', 'running');
		}
	});
	// An image waiting for its picture comes in once it loads, if it is still in view (otherwise, the next time it
	// scrolls into view, still watched), with no stagger (what entered with it has long started), after its own wait.
	const loaded = (e) => {
		const el = e.target;
		if (!loading.has(el)) return;
		if (e.type === 'error' || !el.naturalWidth) return clear(el);
		const shown = inView.has(el);
		loading.delete(el);
		inView.delete(el);
		clearTimeout(limits.get(el));
		limits.delete(el);
		if (!shown) return;
		io.unobserve(el);
		// Its own wait still holds.
		const step = waits(el);
		if (step) el.setAttribute('data-appear-step', String(step));
		el.setAttribute('data-appear-state', 'running');
	};
	// Only what is still below the screen waits: anything a visitor can already see (or has scrolled past) stays.
	// Everything is measured before anything is armed, so the page is laid out once.
	const arm = (els) => {
		// An entrance can move the box the browser is scrolling to, including when the anchor sits inside a section.
		let target = null;
		try {
			if (location.hash) target = document.getElementById(decodeURIComponent(location.hash.slice(1)));
		} catch {
			// A fragment with invalid escapes has no target.
		}
		const below = els.filter((el) => {
			if (checked.has(el) || !el.isConnected || !PRESETS.includes(el.getAttribute('data-appear'))) return false;
			checked.add(el);
			return !el.contains(target) && el.getClientRects().length > 0 && el.getBoundingClientRect().top >= innerHeight;
		});
		for (const el of below) {
			el.setAttribute('data-appear-state', 'waiting');
			marked.add(el);
			io.observe(el);
		}
	};
	// Content that arrives later (a page a visitor moves to, a section shown later) is measured once the page has
	// been still for a moment: a new page starts at its top (or its anchor), not where the last one was left, and may
	// glide there, starting a few frames later. Until then it shows as it is.
	const quiet = () => {
		clearTimeout(timer);
		timer = setTimeout(() => {
			timer = 0;
			removeEventListener('scroll', quiet);
			const found = pending;
			pending = [];
			if (on) arm(found);
		}, 150);
	};
	const later = (els) => {
		if (!els.length) return;
		pending.push(...els);
		if (!timer) addEventListener('scroll', quiet, { passive: true });
		quiet();
	};
	const within = (root) => (root.nodeType === 1 ? [...(root.matches('[data-appear]') ? [root] : []), ...root.querySelectorAll('[data-appear]')] : []);
	const mo = new MutationObserver((records) => {
		const found = [];
		for (const r of records) {
			if (r.type === 'childList') r.addedNodes.forEach((n) => found.push(...within(n)));
			else if (PRESETS.includes(r.target.getAttribute('data-appear'))) {
				// Changed, or taken away and given back before this saw it: measured afresh unless it is already coming in.
				if (!marked.has(r.target)) checked.delete(r.target);
				found.push(r.target);
			}
			else {
				// A preset taken away lets go at once, and one given back later counts afresh.
				checked.delete(r.target);
				if (marked.has(r.target)) clear(r.target);
			}
		}
		for (const el of marked) if (!el.isConnected) clear(el);
		later(found);
	});
	// An entrance is over when it ends, or when it stops early (the element was hidden). A heading's words or lines are
	// over when the last of them ends, or when any stops early.
	const done = (e) => {
		if ((e.animationName === 'so-appear-fade' || e.animationName.startsWith('so-appear-reveal-')) && marked.has(e.target) && e.target.getAttribute('data-appear-state') === 'running') clear(e.target);
		if (e.animationName !== 'so-appear-word' && e.animationName !== 'so-appear-line') return;
		for (const [el, run] of runs) if (run.spans.includes(e.target) && (e.type === 'animationcancel' || e.target === run.spans[run.spans.length - 1])) clear(el);
	};
	// A heading laid out afresh while its words or lines come in (the window made narrower or wider) could wrap
	// differently split: it shows whole. Only the width counts: a phone's address bar showing and hiding as it scrolls
	// changes the height. (A heading whose lines rise is watched for its own width too, see widths.)
	let width = innerWidth;
	const resized = () => {
		if (innerWidth === width) return;
		width = innerWidth;
		for (const el of [...runs.keys()]) clear(el);
	};
	// Keyboard focus moving inside shows it at once, and for good: it never comes in again behind the visitor's back.
	// So does focus on a link or button around an image (a photo that opens full size), or on its own frame.
	const focused = (e) => {
		const around = e.target instanceof Element && e.target.matches('a[href], button, .so-img-frame') ? e.target : null;
		for (const el of marked) if (el.contains(e.target) || (around && el.tagName === 'IMG' && around.contains(el))) clear(el);
	};
	const stop = () => {
		on = false;
		mo.disconnect();
		// Reports already queued are dropped with the rest, so none reaches an element armed afresh later.
		io.takeRecords();
		io.disconnect();
		clearTimeout(recheck);
		recheck = 0;
		clearTimeout(timer);
		timer = 0;
		removeEventListener('scroll', quiet);
		pending = [];
		for (const el of [...marked]) clear(el);
	};
	const update = () => {
		const want = ${active};
		if (want === on) return;
		if (!want) return stop();
		on = true;
		checked = new WeakSet();
		mo.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-appear'] });
		arm(within(document.body));
	};
	motion.addEventListener('change', update);
	document.addEventListener('animationend', done, true);
	document.addEventListener('animationcancel', done, true);
	document.addEventListener('focusin', focused, true);
	document.addEventListener('load', loaded, true);
	document.addEventListener('error', loaded, true);
	addEventListener('resize', resized);
	if (document.fonts) document.fonts.addEventListener('loadingdone', fontsChanged);${watchMode}
	update();
	return () => {
		motion.removeEventListener('change', update);
		document.removeEventListener('animationend', done, true);
		document.removeEventListener('animationcancel', done, true);
		document.removeEventListener('focusin', focused, true);
		document.removeEventListener('load', loaded, true);
		document.removeEventListener('error', loaded, true);
		removeEventListener('resize', resized);
		if (document.fonts) document.fonts.removeEventListener('loadingdone', fontsChanged);${instrument ? "\n\t\tmode.disconnect();\n\t\tdocument.removeEventListener('so-appear-release', release);" : ''}
		stop();
		if (widths) widths.disconnect();
	};
}
`;
}

/**
 * What a code component's source carries when it may show an entrance, however its author writes it: a preset on its
 * markup, or an entrance it passes to a design inside (any but a written-in `none`, or `undefined`, the default its
 * props give it). Placing its placement's own entrance as it is (`data-appear={so_appear}`, as every theme section
 * does) shows one only when a placement chooses one, which the placements themselves say.
 */
const CODE_ENTRANCE =
  /\bdata-appear\s*=(?!\s*\{\s*so_appear\s*\})|\bso_appear\s*=(?!=)(?!\s*\{?\s*["'`]none["'`]|\s*\{?\s*undefined\s*[,}])/;

/**
 * An element's entrance a code component's placements choose through one of its own properties, written exactly as
 * `data-appear={headingEntrance === 'words' ? 'words' : undefined}` (Foundation's heroes, #3503), for a heading's
 * words or lines or an image's settle-in. Such a gate shows an entrance only on a placement whose property names that preset,
 * so a site whose placements all leave it off is generated without entrances. A gate on a name the component does not
 * declare as a property is like any other entrance in its markup.
 */
const GATED_ENTRANCE =
  /\bdata-appear\s*=\s*\{\s*([A-Za-z_$][\w$]*)\s*===\s*(["'])(words|lines|settle)\2\s*\?\s*(["'])\3\4\s*:\s*undefined\s*\}/g;

/**
 * A gated preset written as a value rather than compared with: handed on to a component the code places
 * (`<Hero headingEntrance="words" />`, `={'words'}`, `{...{ headingEntrance: 'words' }}`), which no placement here
 * records. Read in one pass, it may also count a value that never reaches a gate (`<p class="words">`), which only
 * ships the observer; a comparison (`=== 'words'`, `<= 'words'`) passes nothing.
 */
const PASSES_GATED = /(?:(?<![=!<>])=(?!=)\s*(?:\{\s*)?|:\s*)(["'`])(?:words|lines|settle)\1/;

/** A code component's entrance its placements choose: the property, and the preset it shows when set to it. */
export type CodeGate = { prop: string; preset: string };

const gatesRead = new WeakMap<ComponentDefinition, { source: unknown; properties: unknown; always: boolean; gates: CodeGate[] }>();

/**
 * A code component's entrances: whether its markup shows one whoever places it (`always`), and the properties whose
 * value shows one on a placement (`gates`). Read once for each definition.
 */
export function codeEntrances(def: ComponentDefinition): { always: boolean; gates: CodeGate[] } {
  const known = gatesRead.get(def);
  // Read again if the definition was changed in place.
  if (known && known.source === def.source && known.properties === def.properties) return known;
  const source = typeof def.source === 'string' ? def.source : '';
  const gates: CodeGate[] = [];
  const rest = source.replace(GATED_ENTRANCE, (gate, prop: string, _q: string, preset: string) => {
    if (!def.properties || !Object.hasOwn(def.properties, prop)) return gate;
    if (!gates.some((g) => g.prop === prop && g.preset === preset)) gates.push({ prop, preset });
    return '';
  });
  // What is left still shows an entrance through its markup, or passes a gated preset to a component it places.
  const found = { source: def.source, properties: def.properties, always: CODE_ENTRANCE.test(rest) || PASSES_GATED.test(rest), gates };
  gatesRead.set(def, found);
  return found;
}

/**
 * Whether a placement's props open one of its code component's gates (codeEntrances): the property names the gate's
 * preset, or is left empty while its default does, as the generator passes it. A value bound to something else (a
 * design's property, an entry's field) may name it on some page, so it counts.
 */
export function gateOpen(def: ComponentDefinition, props: Record<string, unknown> | undefined): boolean {
  return codeEntrances(def).gates.some(({ prop, preset }) => {
    const value = (props && Object.hasOwn(props, prop) ? props[prop] : undefined) ?? def.properties?.[prop]?.default;
    return value === preset || (value !== null && typeof value === 'object');
  });
}

/**
 * The definition that shows a placement's own entrance: its own, or for a design's file converted to code
 * (`generatedFrom`), that design, whose file it is and which took the entrance from its placement.
 */
function entranceTaker(state: ProjectState, defId: string): ComponentDefinition | undefined {
  const def = state.components[defId];
  return def?.kind === 'code' && def.generatedFrom && Object.hasOwn(state.components, def.generatedFrom)
    ? state.components[def.generatedFrom]
    : def;
}

/**
 * Whether a visitor of the generated site can meet an entrance: one of its pages (drafts included while editing; a
 * published build is generated without them), a collection's entry layout while an entry has a page, its archive
 * layout while an archive page shows it, or the shared header or footer while any of those pages shows it, holds a
 * section, container or image with a preset, or places a component whose design does, at any depth; or a top-level
 * section of a page not served as plain HTML, or of such a layout, takes one from the site's motion style
 * (siteEntrances). A component nothing places, a design's root entrance its only placement turns off (`none`), and a
 * preset on a placement that cannot take one (a code component's) never turn the observer on.
 */
export function usesAppear(state: ProjectState): boolean {
  // What the site's structure shows, read without any placement's props; then only the gated placements' own choice,
  // so an edit to a placement's text never walks the project again (src/generator/cache.ts).
  const found = derived(state, 'appearScan', appearScan);
  if (found === true) return true;
  // The site's motion style on a page, which asks whether the page is served as plain HTML (and so reads placements).
  if (state.site.pageOrder.some((id) => Object.hasOwn(state.pages, id) && takesSiteEntrance(state, { kind: 'page', id }))) return true;
  return found.some((ref) => gateOpenAt(state, ref));
}

/** Where a placement with a gated entrance sits: the tree that holds it, the node and its component. */
type TreeAt = { kind: 'page' | 'component' | 'template' | 'archive'; id: string } | { kind: 'shell'; id: 'header' | 'footer' };
type GateRef = { at: TreeAt; nodeId: string; defId: string };

function treeAt(state: ProjectState, at: TreeAt): NodeTree | undefined {
  switch (at.kind) {
    case 'page':
      return Object.hasOwn(state.pages, at.id) ? state.pages[at.id] : undefined;
    case 'shell':
      return state.site.shell[at.id];
    case 'component':
      return Object.hasOwn(state.components, at.id) ? state.components[at.id]?.tree : undefined;
    case 'template':
    case 'archive': {
      const settings = Object.hasOwn(state.collections ?? {}, at.id) ? state.collections![at.id]?.settings : undefined;
      return at.kind === 'template' ? settings?.template : settings?.archiveTemplate;
    }
  }
}

function gateOpenAt(state: ProjectState, ref: GateRef): boolean {
  const n = treeAt(state, ref.at)?.nodes?.[ref.nodeId];
  const def = Object.hasOwn(state.components, ref.defId) ? state.components[ref.defId] : undefined;
  return n?.kind === 'instance' && def?.kind === 'code' && gateOpen(def, n.props);
}

/**
 * usesAppear's walk of the site's structure: `true` when it shows an entrance whatever its placements choose, or else
 * the placements whose code gates an entrance on their own property (codeEntrances), whose choice decides.
 */
function appearScan(state: ProjectState): true | GateRef[] {
  // Each design once for each way it is reached: with its root's own entrance turned off by its placement, or not.
  const seen = new Map<string, true | GateRef[]>();
  const holds = (tree: NodeTree | undefined, at: TreeAt, rootOff = false, def?: ComponentDefinition): true | GateRef[] => {
    const rootId = rootOff ? tree?.rootIds[0] : undefined;
    const gates = new Map<string, GateRef>();
    for (const n of Object.values(tree?.nodes ?? {})) {
      if (((n.kind === 'element' && isAppearPreset(n.appear)) || showsWords(def, n)) && n.id !== rootId) return true;
      // An image settles in by its own choice, at a design's root too: no placement turns it off.
      if (n.kind === 'image' && isImageAppearPreset(n.appear)) return true;
      if (n.kind !== 'instance') continue;
      // A design's root takes its placement's choice first.
      const choice = n.id === rootId ? 'none' : n.appear;
      if (isAppearPreset(choice) && entranceCapable(state, entranceTaker(state, n.definitionId))) return true;
      // A code component's gated entrance is this placement's own choice, so it is asked of the placement, not once per design.
      const placed = Object.hasOwn(state.components, n.definitionId) ? state.components[n.definitionId] : undefined;
      if (placed?.kind === 'code' && codeEntrances(placed).gates.length) add(gates, { at, nodeId: n.id, defId: n.definitionId });
      const inner = placesAppear(n.definitionId, choice === 'none');
      if (inner === true) return true;
      for (const ref of inner) add(gates, ref);
    }
    return [...gates.values()];
  };
  // Code placing code passes its own props, which nothing here reads: a gated entrance there may be open.
  const placedByCode = (defId: string): boolean => {
    const def = Object.hasOwn(state.components, defId) ? state.components[defId] : undefined;
    return def?.kind === 'code' && codeEntrances(def).gates.length > 0;
  };
  const placesAppear = (defId: string, rootOff: boolean): true | GateRef[] => {
    const key = `${rootOff ? 'off' : 'on'}:${defId}`;
    const known = seen.get(key);
    if (known !== undefined) return known;
    // A design that leads back to itself finds nothing new there.
    seen.set(key, []);
    const def = state.components[defId];
    if (!def) return [];
    let found: true | GateRef[];
    if (def.kind !== 'code') found = holds(def.tree, { kind: 'component', id: defId }, rootOff, def);
    else if (codeEntrances(def).always) found = true;
    else {
      // What a design it places holds is that design's own (its gated placements included); code it places is given
      // props nothing here reads.
      const refs = new Map<string, GateRef>();
      let on = false;
      for (const d of def.dependencies ?? []) {
        const inner = placesAppear(d, false);
        if (inner === true || placedByCode(d)) {
          on = true;
          break;
        }
        for (const ref of inner) add(refs, ref);
      }
      found = on ? true : [...refs.values()];
    }
    seen.set(key, found);
    return found;
  };
  const gates = new Map<string, GateRef>();
  /** Whether a tree shows an entrance whatever its placements choose; its gated placements are kept when `shown`. */
  const shows = (tree: NodeTree | undefined, at: TreeAt, shown: () => boolean = () => true): boolean => {
    const found = holds(tree, at);
    if (found === true) return shown();
    if (found.length && shown()) for (const ref of found) add(gates, ref);
    return false;
  };
  const pages = state.site.pageOrder.filter((id) => Object.hasOwn(state.pages, id)).map((id) => state.pages[id]);
  const parts = ['header', 'footer'] as const;
  const onPages = parts.filter((part) => pages.some((p) => showsPart(p, part)));
  if (pages.some((p) => shows(p, { kind: 'page', id: p.id }))) return true;
  if (onPages.some((part) => shows(state.site.shell[part], { kind: 'shell', id: part }))) return true;
  // The rest only a collection's pages can show: its entry layout while an entry has a page, its archive layout while
  // an archive page shows it, and a shared part no page shows (those pages always show both). Which pages there are is
  // read from every entry, so it is asked only for what holds an entrance.
  let entryIds: Set<string> | undefined;
  let archiveIds: Set<string> | undefined;
  const withEntries = () => (entryIds ??= new Set(siteEntries(state).map((e) => e.collection.settings.id)));
  const withArchives = () => (archiveIds ??= new Set(derived(state, 'archivePages', archivePages).map((p) => p.collectionId)));
  const inLayout = Object.entries(state.collections ?? {}).some(([id, collection]) => {
    const settings = collection?.settings;
    if (!settings) return false;
    // A collection keeps a layout while its pages are off; that one asks nothing of the entries.
    // Its top-level sections may take their entrance from the site's motion style rather than hold one (#3506); a
    // layout is never served as plain HTML, so that asks nothing of its placements' other props.
    const reaches = (tree: NodeTree | undefined, at: { kind: 'template' | 'archive'; id: string }, shown: () => boolean): boolean =>
      shows(tree, at, shown) || (takesSiteEntrance(state, at) && shown());
    if (hasDetailPages(settings) && reaches(settings.template, { kind: 'template', id }, () => withEntries().has(id))) return true;
    return (
      hasArchivePages(settings) &&
      hasArchiveLayout(settings) &&
      reaches(settings.archiveTemplate, { kind: 'archive', id }, () => withArchives().has(id))
    );
  });
  if (
    inLayout ||
    parts.some(
      (part) =>
        !onPages.includes(part) &&
        shows(state.site.shell[part], { kind: 'shell', id: part }, () => withEntries().size > 0 || withArchives().size > 0)
    )
  )
    return true;
  return [...gates.values()];
}

/** Keeps each placement once, however many ways it was reached. */
function add(into: Map<string, GateRef>, ref: GateRef): void {
  const key = `${ref.at.kind}:${ref.at.id}:${ref.nodeId}`;
  if (!into.has(key)) into.set(key, ref);
}
