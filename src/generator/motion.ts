import type { ComponentDefinition, MotionSpeed, ProjectState } from '@shared/types';
import { APPEAR_TIMING, HEADING_WORDS_JS, appearTimingCss, siteMotionSpeed } from './appear';
import { derived, isTracked } from './cache';
import { perRun } from './structured-data';

/**
 * Motion helpers for the site's own code (#3508): Svelte actions a code component (a project's, a theme's or a
 * package's) imports from `runtime/motion.js` to reveal itself or its items as they scroll into view, bring a heading's
 * words in one after another, follow its own progress through the screen, or move a row past as a pausable marquee.
 * Each arms only what JavaScript can bring back, only on screens whose visitor has not asked for reduced motion, and
 * takes its timing from the site's speed (--so-appear-duration and --so-appear-step, the entrances' own, see appear.ts),
 * so motion written in code moves as the rest of the site does. The module and its rules are written only while some
 * code component's source names the module, so a site without such code has none of it.
 */

export const MOTION_FILE = 'motion.js';

/** Every quoted path in a source that ends in the module's name. */
const QUOTED_MOTION = /['"`]([^'"`\n]*\bmotion(?:\.js)?)['"`]/g;

/**
 * Whether a module path names the helpers, however it leads to them (`../runtime/motion.js`,
 * `#lib/siteorigin/runtime/motion.js`, `../runtime/./motion`): its last two segments, once `.` and `..` are taken out,
 * are the runtime folder and the module.
 */
function namesMotion(spec: string): boolean {
  const parts: string[] = [];
  for (const seg of spec.split('/')) {
    if (seg === '.' || seg === '') continue;
    if (seg === '..' && parts.length && parts[parts.length - 1] !== '..') parts.pop();
    else parts.push(seg);
  }
  return parts.length >= 2 && parts[parts.length - 2] === 'runtime' && /^motion(?:\.js)?$/.test(parts[parts.length - 1]);
}

/** Whether a code component's code names the motion helpers. */
export function importsMotion(def: ComponentDefinition): boolean {
  if (def.kind !== 'code' || typeof def.source !== 'string' || !def.source.includes('motion')) return false;
  for (const m of def.source.matchAll(QUOTED_MOTION)) if (namesMotion(m[1])) return true;
  return false;
}

/** Whether some component of the site imports the motion helpers (see importsMotion), placed or not. */
export function usesMotion(state: ProjectState): boolean {
  return Object.values(state.components).some(importsMotion);
}

/** usesMotion, worked out once per state in a cached run (`derived`, so a file that asks depends on the answer alone). */
export function motionHelpers(state: ProjectState): boolean {
  return isTracked(state) ? derived(state, 'usesMotion', usesMotion) : perRun(state, 'usesMotion', usesMotion);
}

/** The longest stagger, in steps: later items that enter together start with the last of them. */
const MAX_STEP = 4;
/** A heading's words: the most time between one word and the next, and the most from its first word to its last, at standard speed. */
const WORD_GAP_MS = 70;
const WORD_SPREAD_MS = 350;
/** How far a marquee's row travels each second at standard speed, slow enough to read each name as it passes. */
const MARQUEE_PACE = 40;

/**
 * The helpers' rules, appended to site.css while some code imports them: the site's speed variables first when the
 * site has no entrances to set them (`timing`), then rules that each apply only to what an action has armed, and only on
 * a screen whose visitor has not asked for reduced motion, so in print, with reduced motion and before the actions run
 * nothing here matches. Waiting holds an element transparent with a paused animation (so no rule of the component's own
 * can show it early) without moving the box the observer watches; coming in fades it in, lifted or scaled as asked,
 * after its place in a staggered list. Keyboard focus inside shows it at once. The marquee's row and its copy move by
 * exactly one row and its gap, and hold still while pointed at or paused.
 */
export function motionCss(speed: MotionSpeed = 'standard', timing = true): string {
  const ease = 'cubic-bezier(0.22, 1, 0.36, 1)';
  return `/* Motion helpers (runtime/${MOTION_FILE}): only what its actions arm, only on screens and without reduced motion. */
${timing ? `${appearTimingCss(speed)}\n` : ''}@keyframes so-motion-wait { from, to { opacity: 0; } }
@keyframes so-motion-fade { from { opacity: 0; } }
@keyframes so-motion-lift { from { transform: translateY(0.75rem); } }
@keyframes so-motion-scale { from { transform: scale(0.96); } }
@keyframes so-motion-word { from { opacity: 0; transform: translateY(0.75rem); } }
@keyframes so-motion-marquee { to { transform: translateX(var(--so-marquee-shift, 0px)); } }
@media screen and (prefers-reduced-motion: no-preference) {
  [data-so-reveal="waiting"]:not(:focus-within) { animation: so-motion-wait 1s paused both; }
  [data-so-reveal="running"]:not(:focus-within) { animation: so-motion-fade var(--so-appear-duration, ${APPEAR_TIMING.standard.duration}ms) ${ease} backwards; }
  [data-so-reveal="running"][data-so-reveal-effect="lift"]:not(:focus-within) { animation-name: so-motion-fade, so-motion-lift; }
  [data-so-reveal="running"][data-so-reveal-effect="scale"]:not(:focus-within) { animation-name: so-motion-fade, so-motion-scale; }
${Array.from({ length: MAX_STEP }, (_, i) => `  [data-so-reveal="running"][data-so-reveal-step="${i + 1}"] { animation-delay: calc(var(--so-appear-step, ${APPEAR_TIMING.standard.step}ms) * ${i + 1}); }`).join('\n')}
  [data-so-reveal-words][data-so-reveal] [data-so-word] { display: inline-block; }
  [data-so-reveal-words][data-so-reveal="running"]:not(:focus-within) { animation: none; }
  [data-so-reveal-words][data-so-reveal="running"]:not(:focus-within) [data-so-word] { animation: so-motion-word var(--so-appear-duration, ${APPEAR_TIMING.standard.duration}ms) ${ease} var(--so-word-delay, 0ms) backwards; }
  [data-so-marquee="moving"] > * { animation: so-motion-marquee var(--so-marquee-duration, 30s) linear infinite; }
  [data-so-marquee="moving"][data-so-marquee-reverse] > * { animation-direction: reverse; }
  [data-so-marquee="moving"]:is(:hover, [data-so-marquee-paused]) > * { animation-play-state: paused; }
}
`;
}

/** The helpers' rules at the site's speed; with its speed variables unless the site's entrances already set them. */
export function siteMotionCss(state: ProjectState, entrances: boolean): string {
  return motionCss(siteMotionSpeed(state), !entrances);
}

/**
 * The helpers, as plain portable source. Every helper is a Svelte action and does its work only in the browser, so the
 * module is safe to load while a page renders on the server. The editor's variant (`instrument`) also waits for
 * Preview: in Edit every helper holds still and shows everything, and each return to Preview starts them afresh.
 */
export function motionJs(instrument = false): string {
  const allowed = instrument
    ? `media.matches && !!window.__siteoriginBridge && !document.documentElement.hasAttribute('data-so-editing')`
    : 'media.matches';
  const watchMode = instrument
    ? `
	// The editor's Edit mode holds everything still; Preview moves as visitors see it.
	const mode = new MutationObserver(update);
	mode.observe(document.documentElement, { attributes: true, attributeFilter: ['data-so-editing'] });`
    : '';
  return `// Generated by SiteOrigin Builder. Do not edit: changes are overwritten.
/**
 * Motion helpers for the site's own components: Svelte actions, used as \`use:reveal\` and so on, imported from this
 * file ('../runtime/motion.js' in a component). Each does nothing for a visitor who asks for reduced motion, in print, or
 * before the page's scripts run: everything shows as written. What they arm moves at the site's speed (the stylesheet's
 * --so-appear-duration and --so-appear-step), as the site's own entrances do.
 *
 * - \`use:reveal\`: the element comes in the first time it scrolls into view, if it was still below the screen when it
 *   arrived (anything already in view stays as it is). \`use:reveal={{ effect: 'fade' | 'lift' | 'scale' }}\` chooses
 *   how (lift by default); \`use:reveal={{ stagger: true }}\` brings in the element's children instead, those that come
 *   into view together one after another.
 * - \`use:revealWords\`: a heading of plain text comes in word by word, the same way. Its words stay its own text, so
 *   its name to assistive technology is unchanged, and it is whole again once they are in. A heading whose words would
 *   move if split (a word broken across lines, text that mixes directions) comes in whole.
 * - \`use:scrollProgress\`: the element's --so-scroll-progress goes from 0, as its top reaches the bottom of the screen,
 *   to 1, as its bottom leaves the top. It is unset when motion is not welcome, so use it on a child's opacity or
 *   transform (\`translate: 0 calc(var(--so-scroll-progress) * -3rem)\`), which then simply stays put.
 * - \`use:marquee\`: an element holding one row (a list of logos, say) moves that row past without a seam while it is
 *   wider than the element, pausing while it is pointed at, while \`use:marquee={{ paused }}\` is true (give visitors a
 *   button for it), and holding still as the wrapped row while keyboard focus is inside. \`reverse: true\` moves it the
 *   other way. The copy of the row that closes the loop is hidden from assistive technology and the keyboard.
 */
const MOTION = 'screen and (prefers-reduced-motion: no-preference)';
const EFFECTS = ['fade', 'lift', 'scale'];

/**
 * Calls \`change(true)\` while motion is welcome (a screen, no wish for reduced motion) and \`change(false)\` once it
 * stops being, and gives back what stops listening. Without matchMedia, motion is never welcome.
 */
function watch(change) {
	if (typeof matchMedia !== 'function') return () => {};
	const media = matchMedia(MOTION);
	let on = false;
	// A page being printed is laid out as written, whenever the browser tells the media query.
	let printing = false;
	const update = () => {
		const want = !printing && ${allowed};
		if (want === on) return;
		on = want;
		change(on);
	};
	const print = (e) => {
		printing = e.type === 'beforeprint';
		update();
	};
	media.addEventListener('change', update);
	addEventListener('beforeprint', print);
	addEventListener('afterprint', print);${watchMode}
	update();
	return () => {
		media.removeEventListener('change', update);
		removeEventListener('beforeprint', print);
		removeEventListener('afterprint', print);${instrument ? '\n\t\tmode.disconnect();' : ''}
		if (on) change((on = false));
	};
}

/** A length the site's stylesheet sets on the root, in ms, or \`fallback\` when it sets none. */
function timing(name, fallback) {
	const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
	const set = parseFloat(raw) * (/[^m]s$/.test(raw) ? 1000 : 1);
	return Number.isFinite(set) && set >= 0 ? set : fallback;
}
const duration = () => timing('--so-appear-duration', ${APPEAR_TIMING.standard.duration});
const step = () => timing('--so-appear-step', ${APPEAR_TIMING.standard.step});

/**
 * Runs \`fn\` once the page has been still for a moment, and gives back what cancels it. A page arrives at its top, or
 * its anchor, or where the visitor left it, and may glide there: what is below the screen is measured once it settles.
 */
const settling = new Set();
let settleTimer = 0;
function settled() {
	clearTimeout(settleTimer);
	settleTimer = setTimeout(() => {
		settleTimer = 0;
		removeEventListener('scroll', settled);
		const due = [...settling];
		settling.clear();
		for (const fn of due) fn();
	}, 150);
}
function afterSettling(fn) {
	if (!settling.size) addEventListener('scroll', settled, { passive: true });
	settling.add(fn);
	settled();
	return () => {
		if (!settling.delete(fn) || settling.size) return;
		clearTimeout(settleTimer);
		settleTimer = 0;
		removeEventListener('scroll', settled);
	};
}

/** Whether an element is laid out entirely below the screen. */
const below = (el) => el.getClientRects().length > 0 && el.getBoundingClientRect().top >= innerHeight;
const inOrder = (a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);

${HEADING_WORDS_JS}

/**
 * Splits a heading's words, each starting its place in turn after \`start\` ms, and gives back what puts the heading's
 * own text back; or leaves it whole and gives back null. Each word is measured where it is written, and again once
 * split: a heading whose words would move stays whole, so splitting never changes how it wraps or reads. The page
 * changing the text meanwhile (the component's own update) calls \`changed\`.
 */
function splitWords(el, start, changed) {
	const text = headingText(el);
	if (!text) return null;
	const value = text.nodeValue;
	const words = [...value.matchAll(WORD)].map((m) => [m.index, m.index + m[0].length]);
	if (words.length < 2) return null;
	const range = document.createRange();
	const before = words.map(([a, b]) => {
		range.setStart(text, a);
		range.setEnd(text, b);
		return range.getClientRects();
	});
	if (before.some((rects) => rects.length !== 1)) return null;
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
	const watchText = new MutationObserver(changed);
	const undo = () => {
		watchText.disconnect();
		el.removeAttribute('data-so-reveal-words');
		// The page's own text goes back where it was, unless the page has replaced what stood there.
		const first = nodes.find((n) => n.parentNode === parent);
		if (first && !text.parentNode) parent.insertBefore(text, first);
		for (const n of nodes) if (n.parentNode === parent) n.remove();
	};
	text.before(...nodes);
	text.remove();
	el.setAttribute('data-so-reveal-words', '');
	const moved = spans.some((span, i) => {
		const was = before[i][0];
		const now = span.getBoundingClientRect();
		return Math.abs(was.left - now.left) > 1 || Math.abs(was.right - now.right) > 1 || Math.abs(was.top + was.bottom - now.top - now.bottom) / 2 > was.height / 2;
	});
	if (moved) {
		undo();
		return null;
	}
	const scale = duration() / ${APPEAR_TIMING.standard.duration};
	const gap = Math.min(${WORD_GAP_MS}, ${WORD_SPREAD_MS} / (spans.length - 1)) * scale;
	spans.forEach((span, i) => span.style.setProperty('--so-word-delay', Math.round(start + i * gap) + 'ms'));
	watchText.observe(text, { characterData: true });
	return { spans, undo, end: start + ${WORD_SPREAD_MS} * scale + duration() };
}

/**
 * Brings in what is still below the screen as it first scrolls into view: the element itself, or with \`stagger\`
 * each of its children (those arriving later too), items that come into view together one after another. \`words\`
 * brings a heading in word by word (revealWords). Each comes in once; one that keyboard focus reaches shows at once.
 */
function entrance(node, options, words) {
	let opts = options || {};
	const marked = new Set();
	const timers = new Map();
	let checked = new WeakSet();
	let io = null;
	let mo = null;
	let cancel = null;
	let split = null;
	const targets = () => (opts.stagger && !words ? [...node.children] : [node]);
	const clear = (el) => {
		marked.delete(el);
		clearTimeout(timers.get(el));
		timers.delete(el);
		io?.unobserve(el);
		if (el === node && split) {
			const { undo } = split;
			split = null;
			undo();
			removeEventListener('resize', resized);
		}
		el.removeAttribute('data-so-reveal');
		el.removeAttribute('data-so-reveal-effect');
		el.removeAttribute('data-so-reveal-step');
	};
	// A heading laid out afresh while its words come in (the window made wider or narrower) shows whole.
	let width = 0;
	const resized = () => innerWidth !== width && clear(node);
	const enter = (entries) => {
		const entering = entries.filter((e) => e.isIntersecting && marked.has(e.target) && e.target.getAttribute('data-so-reveal') === 'waiting').map((e) => e.target);
		entering.sort(inOrder);
		const unit = entering.length ? step() : 0;
		let place = 0;
		for (const el of entering) {
			io.unobserve(el);
			if (el.matches(':focus-within')) {
				clear(el);
				continue;
			}
			const at = Math.min(place++, ${MAX_STEP});
			if (at) el.setAttribute('data-so-reveal-step', String(at));
			let end = duration() + at * unit;
			if (words) {
				split = splitWords(el, at * unit, () => clear(el));
				if (split) {
					width = innerWidth;
					addEventListener('resize', resized);
					end = split.end;
				}
			}
			// However its animation ends (or never starts), it is done soon after.
			timers.set(el, setTimeout(() => clear(el), end + 1000));
			el.setAttribute('data-so-reveal', 'running');
		}
	};
	// Only what is below the screen waits; everything is measured before anything is armed, so the page lays out once.
	const arm = () => {
		cancel = null;
		const fresh = targets().filter((el) => {
			if (checked.has(el) || !el.isConnected) return false;
			checked.add(el);
			return below(el);
		});
		for (const el of fresh) {
			el.setAttribute('data-so-reveal-effect', words ? 'fade' : EFFECTS.includes(opts.effect) ? opts.effect : 'lift');
			el.setAttribute('data-so-reveal', 'waiting');
			marked.add(el);
			io.observe(el);
		}
	};
	const later = () => {
		cancel?.();
		cancel = afterSettling(arm);
	};
	const done = (e) => {
		const el = e.target;
		if (words && el.hasAttribute('data-so-word')) {
			if (split && (e.type === 'animationcancel' || el === split.spans[split.spans.length - 1])) clear(node);
			return;
		}
		if (e.animationName === 'so-motion-fade' && marked.has(el) && el.getAttribute('data-so-reveal') === 'running') clear(el);
	};
	const focused = (e) => {
		for (const el of marked) if (el.contains(e.target)) clear(el);
	};
	const start = () => {
		checked = new WeakSet();
		io = new IntersectionObserver(enter);
		if (opts.stagger && !words) {
			// Items that arrive later are measured once the page settles; items taken away let go.
			mo = new MutationObserver(() => {
				for (const el of [...marked]) if (el.parentNode !== node) clear(el);
				later();
			});
			mo.observe(node, { childList: true });
		}
		later();
	};
	const stop = () => {
		cancel?.();
		cancel = null;
		mo?.disconnect();
		mo = null;
		for (const el of [...marked]) clear(el);
		io?.disconnect();
		io = null;
	};
	if (typeof IntersectionObserver !== 'function' || typeof MutationObserver !== 'function') return {};
	node.addEventListener('animationend', done);
	node.addEventListener('animationcancel', done);
	node.addEventListener('focusin', focused);
	const unwatch = watch((on) => (on ? start() : stop()));
	return {
		update(next) {
			const was = !!opts.stagger;
			opts = next || {};
			// A list that starts or stops staggering is measured afresh.
			if (!!opts.stagger !== was && io) {
				stop();
				start();
			}
		},
		destroy() {
			unwatch();
			stop();
			node.removeEventListener('animationend', done);
			node.removeEventListener('animationcancel', done);
			node.removeEventListener('focusin', focused);
		}
	};
}

/** \`use:reveal\`, \`use:reveal={{ effect, stagger }}\`: see the top of this file. */
export function reveal(node, options) {
	return entrance(node, options, false);
}

/** \`use:revealWords\` on a heading: see the top of this file. */
export function revealWords(node) {
	return entrance(node, {}, true);
}

/** \`use:scrollProgress\`: see the top of this file. */
export function scrollProgress(node) {
	let frame = 0;
	let ro = null;
	const paint = () => {
		frame = 0;
		const box = node.getBoundingClientRect();
		const span = innerHeight + box.height;
		const at = span > 0 ? Math.min(1, Math.max(0, (innerHeight - box.top) / span)) : 0;
		node.style.setProperty('--so-scroll-progress', String(Math.round(at * 10000) / 10000));
	};
	const queue = () => {
		if (!frame) frame = requestAnimationFrame(paint);
	};
	const start = () => {
		// Any scrolling, of the page or of something that holds the element, moves it.
		addEventListener('scroll', queue, { passive: true, capture: true });
		addEventListener('resize', queue);
		if (typeof ResizeObserver === 'function') (ro = new ResizeObserver(queue)).observe(node);
		paint();
	};
	const stop = () => {
		removeEventListener('scroll', queue, { capture: true });
		removeEventListener('resize', queue);
		ro?.disconnect();
		ro = null;
		cancelAnimationFrame(frame);
		frame = 0;
		node.style.removeProperty('--so-scroll-progress');
	};
	const unwatch = watch((on) => (on ? start() : stop()));
	return { destroy: unwatch };
}

/** \`use:marquee\`, \`use:marquee={{ paused, reverse }}\`: see the top of this file. */
export function marquee(node, options) {
	let opts = options || {};
	let on = false;
	let held = false;
	let frame = 0;
	let row = null;
	let copy = null;
	let fresh = false;
	let ro = null;
	let mo = null;
	// The inline styles this sets, each with what the element had before, so stopping gives every one back.
	const styled = new Map();
	const set = (el, prop, value) => {
		let had = styled.get(el);
		if (!had) styled.set(el, (had = new Map([['', el.hasAttribute('style')]])));
		if (!had.has(prop)) had.set(prop, [el.style.getPropertyValue(prop), el.style.getPropertyPriority(prop)]);
		el.style.setProperty(prop, value);
	};
	const unstyle = () => {
		for (const [el, had] of styled) {
			for (const [prop, was] of had) if (prop) was[0] ? el.style.setProperty(prop, was[0], was[1]) : el.style.removeProperty(prop);
			if (!had.get('') && !el.style.length) el.removeAttribute('style');
		}
		styled.clear();
	};
	const flags = () => {
		node.toggleAttribute('data-so-marquee-paused', !!opts.paused);
		node.toggleAttribute('data-so-marquee-reverse', !!opts.reverse);
	};
	// Back to the row as written: no copy, no motion, the element's own styles.
	const still = () => {
		copy?.remove();
		copy = null;
		node.removeAttribute('data-so-marquee');
		unstyle();
		mo?.takeRecords();
	};
	const measure = () => {
		frame = 0;
		const rows = [...node.children].filter((el) => el !== copy);
		if (!on || held || rows.length !== 1) return still();
		if (rows[0] !== row) {
			if (row) ro?.unobserve(row);
			row = rows[0];
			ro.observe(row);
			fresh = false;
		}
		// The row laid out on one line, as it moves, to see whether it is wider than the element.
		set(node, 'display', 'flex');
		set(node, 'flex-direction', 'row');
		set(node, 'flex-wrap', 'nowrap');
		set(node, 'overflow', 'hidden');
		set(row, 'flex', 'none');
		set(row, 'width', 'max-content');
		// Layout sizes, which a scaled element leaves as they are (and the row's own motion never changes).
		const scale = node.offsetWidth ? node.getBoundingClientRect().width / node.offsetWidth || 1 : 1;
		const width = row.getBoundingClientRect().width / scale;
		if (width <= node.clientWidth + 0.5) return still();
		// The row's own gap between its items closes the loop too, so the join never shows.
		const gap = parseFloat(getComputedStyle(row).columnGap) || 0;
		set(node, 'column-gap', gap + 'px');
		if (!copy || !fresh) {
			copy?.remove();
			copy = row.cloneNode(true);
			// A picture of the row: never read out, never reached by the keyboard, with no ID or editor marker of its own.
			for (const el of [copy, ...copy.querySelectorAll('*')]) for (const { name } of [...el.attributes]) if (name === 'id' || name.startsWith('data-so-')) el.removeAttribute(name);
			copy.setAttribute('aria-hidden', 'true');
			copy.inert = true;
			// A drawing the component made on a canvas is markup's to copy only as a blank canvas: the copy takes the picture.
			const drawn = row.querySelectorAll('canvas');
			copy.querySelectorAll('canvas').forEach((canvas, i) => {
				try {
					canvas.getContext('2d')?.drawImage(drawn[i], 0, 0);
				} catch {
					// A canvas with nothing to copy (no size yet) stays blank.
				}
			});
			node.append(copy);
			fresh = true;
		}
		// The distance from the row's start to its copy's: one row and its gap, towards the end of a line as it runs.
		const distance = (width + gap) * (getComputedStyle(node).direction === 'rtl' ? -1 : 1);
		const pace = ${MARQUEE_PACE} * ${APPEAR_TIMING.standard.duration} / duration();
		set(node, '--so-marquee-shift', -distance + 'px');
		set(node, '--so-marquee-duration', (Math.abs(distance) / pace).toFixed(2) + 's');
		node.setAttribute('data-so-marquee', 'moving');
		// A page without the site's stylesheet (a component previewed alone) has nothing to move it: the row as written.
		if (getComputedStyle(row).animationName !== 'so-motion-marquee') return still();
		// A copy made afresh while the row moves starts where the row is, so the two stay one track.
		const [moving] = row.getAnimations?.() ?? [];
		for (const a of copy.getAnimations?.() ?? []) if (moving && a.currentTime !== moving.currentTime) a.currentTime = moving.currentTime;
		mo?.takeRecords();
	};
	const queue = () => {
		if (!frame) frame = requestAnimationFrame(measure);
	};
	// Keyboard focus inside holds the row still, as written, so what has focus is in view.
	const focused = () => {
		held = true;
		queue();
	};
	const blurred = (e) => {
		if (e.relatedTarget instanceof Node && node.contains(e.relatedTarget)) return;
		held = false;
		queue();
	};
	const start = () => {
		on = true;
		ro = new ResizeObserver(queue);
		ro.observe(node);
		// The row changed by the page (an item added, a name edited) is copied afresh.
		mo = new MutationObserver(() => {
			fresh = false;
			queue();
		});
		mo.observe(node, { childList: true, subtree: true, characterData: true, attributes: true });
		measure();
	};
	const stop = () => {
		on = false;
		cancelAnimationFrame(frame);
		frame = 0;
		ro?.disconnect();
		ro = null;
		mo?.disconnect();
		mo = null;
		row = null;
		still();
	};
	if (typeof ResizeObserver !== 'function' || typeof MutationObserver !== 'function') return {};
	flags();
	node.addEventListener('focusin', focused);
	node.addEventListener('focusout', blurred);
	const unwatch = watch((allowed) => (allowed ? start() : stop()));
	return {
		update(next) {
			opts = next || {};
			flags();
			mo?.takeRecords();
		},
		destroy() {
			unwatch();
			stop();
			node.removeEventListener('focusin', focused);
			node.removeEventListener('focusout', blurred);
			node.removeAttribute('data-so-marquee-paused');
			node.removeAttribute('data-so-marquee-reverse');
		}
	};
}
`;
}
