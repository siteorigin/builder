import type { ComponentDefinition, MotionSpeed, ProjectState } from '@shared/types';
import { APPEAR_TIMING, HEADING_WORDS_JS, MAX_DELAY, MAX_STAGGER, MAX_STEP, appearTimingCss, siteMotionSpeed } from './appear';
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

/** Every quoted path in a source that ends in the module's name, before any query (`?v=2`). */
const QUOTED_MOTION = /['"`]([^'"`\n?]*\bmotion(?:\.js)?)(?:\?[^'"`\n]*)?['"`]/g;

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

/** A heading's words: the most time between one word and the next, and the most from its first word to its last, at standard speed. */
const WORD_GAP_MS = 70;
const WORD_SPREAD_MS = 350;
/** How far a marquee's row travels each second at standard speed, slow enough to read each name as it passes. */
const MARQUEE_PACE = 40;

/**
 * The helpers' rules, appended to components.css while some code imports them (so a component previewed alone has them
 * too): the site's speed variables first, the same values the entrance rules set, then rules that each apply only to what an action has armed, and only on
 * a screen whose visitor has not asked for reduced motion, so in print, with reduced motion and before the actions run
 * nothing here matches. Waiting holds an element transparent with a paused animation (so no rule of the component's own
 * can show it early) without moving the box the observer watches; coming in fades it in, lifted (up from below, or down
 * from above) or scaled as asked, after its place in a staggered list and its own delay, the entrances' own steps
 * (appear.ts). The lift and the scale are added to the element's own transform (a slotted box's stack, #4600) and end
 * on nothing added, so a turned or flipped box keeps its turn while it comes in. Keyboard focus inside shows it at once. The marquee's row and its copy move by
 * exactly one row and its gap, and hold still while pointed at or paused.
 */
export function motionCss(speed: MotionSpeed = 'standard'): string {
  const ease = 'cubic-bezier(0.22, 1, 0.36, 1)';
  return `/* Motion helpers (runtime/${MOTION_FILE}): only what its actions arm, only on screens and without reduced motion. */
${appearTimingCss(speed)}
@keyframes so-motion-wait { from, to { opacity: 0; } }
@keyframes so-motion-fade { from { opacity: 0; } }
@keyframes so-motion-lift { from { transform: translateY(0.75rem); } to { transform: translateY(0); } }
@keyframes so-motion-drop { from { transform: translateY(-0.75rem); } to { transform: translateY(0); } }
@keyframes so-motion-scale { from { transform: scale(0.96); } to { transform: scale(1); } }
@keyframes so-motion-word { from { opacity: 0; transform: translateY(0.75rem); } }
@keyframes so-motion-marquee { to { transform: translateX(var(--so-marquee-shift, 0px)); } }
@media screen and (prefers-reduced-motion: no-preference) {
  [data-so-reveal="waiting"]:not(:focus-within) { animation: so-motion-wait 1s paused both; }
  [data-so-reveal="running"]:not(:focus-within) { animation: so-motion-fade var(--so-appear-duration, ${APPEAR_TIMING.standard.duration}ms) ${ease} backwards; }
  [data-so-reveal="running"][data-so-reveal-effect="lift"]:not(:focus-within) { animation-name: so-motion-fade, so-motion-lift; animation-composition: replace, add; }
  [data-so-reveal="running"][data-so-reveal-effect="lift"][data-so-reveal-from="above"]:not(:focus-within) { animation-name: so-motion-fade, so-motion-drop; }
  [data-so-reveal="running"][data-so-reveal-effect="scale"]:not(:focus-within) { animation-name: so-motion-fade, so-motion-scale; animation-composition: replace, add; }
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

/** The helpers' rules at the site's speed. */
export function siteMotionCss(state: ProjectState): string {
  return motionCss(siteMotionSpeed(state));
}

/**
 * The helpers, as plain portable source. Every helper is a Svelte action and does its work only in the browser, so the
 * module is safe to load while a page renders on the server. The editor's variant (`instrument`) also waits for
 * Preview: in Edit every helper holds still and shows everything, and each return to Preview starts them afresh.
 */
export function motionJs(instrument = false): string {
  const allowed = instrument
    ? `media.matches && !!(window.__siteoriginBridge || window.__siteoriginLiveViewer) && !document.documentElement.hasAttribute('data-so-editing')`
    : 'media.matches';
  const watchMode = instrument
    ? `
	// The editor's Edit mode holds everything still; Preview, or a live session's viewer, moves as visitors see it. The
	// editor's bridge arrives after the page's components, and marks the page as it takes it over.
	const mode = new MutationObserver(update);
	mode.observe(document.documentElement, { attributes: true, attributeFilter: ['data-so-editing', 'data-so-bridge'] });`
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
 *   how (lift by default; 'scale-subtle', the entrances' own name, is scale), and \`from: 'above'\` brings a lift down
 *   rather than up; \`use:reveal={{ stagger: true }}\` brings in the element's children instead, those that come into
 *   view together one after another (up to ${MAX_STAGGER} steps apart); \`delay: 1\` to \`${MAX_DELAY}\` waits that many steps more,
 *   all told no more than ${MAX_STEP}, as the site's own entrances do.
 * - \`use:revealWords\`: a heading of plain text comes in word by word, the same way (\`use:revealWords={{ delay }}\`
 *   waits as reveal's does). Its words stay its own text, so its name to assistive technology is unchanged, and it is
 *   whole again once they are in. A heading whose words would move if split (a word broken across lines, text that
 *   mixes directions) comes in whole.
 * - \`use:scrollProgress\`: the element's --so-scroll-progress goes from 0, as its top reaches the bottom of the screen,
 *   to 1, as its bottom leaves the top. It is unset when motion is not welcome, so use it on a child's opacity or
 *   transform (\`translate: 0 calc(var(--so-scroll-progress) * -3rem)\`), which then simply stays put.
 * - \`use:marquee\`: an element holding one row (a list of logos, say) moves that row past without a seam while it is
 *   wider than the element, pausing while it is pointed at, while \`use:marquee={{ paused }}\` is true (give visitors a
 *   button for it), and holding still as the wrapped row while keyboard focus is inside. \`reverse: true\` moves it the
 *   other way. The copy of the row that closes the loop is hidden from assistive technology and the keyboard, and a
 *   click on it is a click on the row's own element in the same place; it is made from the row's markup, so a canvas in
 *   it shows what was drawn when it was made.
 */
const MOTION = 'screen and (prefers-reduced-motion: no-preference)';
const EFFECTS = ['fade', 'lift', 'scale'];

/** The effect an entrance asks for (lift by default; the entrances' 'scale-subtle' is scale). */
const effectOf = (opts) => (opts.effect === 'scale-subtle' ? 'scale' : EFFECTS.includes(opts.effect) ? opts.effect : 'lift');
/** How many steps an entrance waits before it starts (\`delay\`, 1 to ${MAX_DELAY}): none for anything else. */
function waits(opts) {
	const n = Number(opts.delay);
	return Number.isInteger(n) && n > 0 ? Math.min(n, ${MAX_DELAY}) : 0;
}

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
	// Only scrolling puts the wait off: more to measure joins the wait already running.
	if (!settling.size) {
		addEventListener('scroll', settled, { passive: true });
		settled();
	}
	settling.add(fn);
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
		el.removeAttribute('data-so-reveal-from');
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
			// Its place in a list, then its own wait, all told no more than the longest wait.
			const at = Math.min(Math.min(place++, ${MAX_STAGGER}) + waits(opts), ${MAX_STEP});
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
			el.setAttribute('data-so-reveal-effect', words ? 'fade' : effectOf(opts));
			if (!words && opts.from === 'above') el.setAttribute('data-so-reveal-from', 'above');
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

/** \`use:reveal\`, \`use:reveal={{ effect, from, stagger, delay }}\`: see the top of this file. */
export function reveal(node, options) {
	return entrance(node, options, false);
}

/** \`use:revealWords\`, \`use:revealWords={{ delay }}\` on a heading: see the top of this file. */
export function revealWords(node, options) {
	return entrance(node, { delay: options?.delay }, true);
}

/** \`use:scrollProgress\`: see the top of this file. */
export function scrollProgress(node) {
	let frame = 0;
	let ro = null;
	let io = null;
	let mo = null;
	let value = '';
	const paint = () => {
		frame = 0;
		const box = node.getBoundingClientRect();
		const span = innerHeight + box.height;
		const at = span > 0 ? Math.min(1, Math.max(0, (innerHeight - box.top) / span)) : 0;
		value = String(Math.round(at * 10000) / 10000);
		node.style.setProperty('--so-scroll-progress', value);
	};
	const queue = () => {
		if (!frame) frame = requestAnimationFrame(paint);
	};
	// The page's own update to the element's style (a style attribute written afresh) takes the value with it: put back.
	const kept = () => {
		if (value && node.style.getPropertyValue('--so-scroll-progress') !== value) queue();
	};
	const start = () => {
		// Any scrolling, of the page or of something that holds the element, moves it; so does the page moving it.
		addEventListener('scroll', queue, { passive: true, capture: true });
		addEventListener('resize', queue);
		// The page growing or shrinking above it (content arriving, say) moves it too.
		if (typeof ResizeObserver === 'function') {
			ro = new ResizeObserver(queue);
			ro.observe(node);
			if (document.body) ro.observe(document.body);
		}
		if (typeof IntersectionObserver === 'function') (io = new IntersectionObserver(queue, { threshold: [0, 0.25, 0.5, 0.75, 1] })).observe(node);
		(mo = new MutationObserver(kept)).observe(node, { attributes: true, attributeFilter: ['style'] });
		paint();
	};
	const stop = () => {
		removeEventListener('scroll', queue, { capture: true });
		removeEventListener('resize', queue);
		ro?.disconnect();
		io?.disconnect();
		mo?.disconnect();
		ro = io = mo = null;
		cancelAnimationFrame(frame);
		frame = 0;
		value = '';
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
	// Which way the row was last laid out to move (null while it is not), so turning it keeps the picture where it is.
	let placed = null;
	let ro = null;
	let mo = null;
	// Every copy this has made, so changes inside one are never taken for the page's own.
	const copies = new WeakSet();
	// The inline styles this sets, each with what the element had before and what this wrote, so stopping gives back
	// every one the page has not changed since; and whether the element had a style attribute at all.
	const styled = new Map();
	const ours = (el, prop, was) => el.style.getPropertyValue(prop) === was.ours && !el.style.getPropertyPriority(prop);
	const set = (el, prop, value) => {
		let had = styled.get(el);
		if (!had) styled.set(el, (had = { attr: el.hasAttribute('style'), props: new Map() }));
		const was = had.props.get(prop);
		// The page's own value, as it was before this first wrote here, or as the page has written it since.
		if (!was || !ours(el, prop, was)) had.props.set(prop, { value: el.style.getPropertyValue(prop), priority: el.style.getPropertyPriority(prop) });
		had.props.get(prop).ours = value;
		el.style.setProperty(prop, value);
	};
	// Gives every element (or only \`one\`) back its own styles: each the page has not written over since.
	const unstyle = (one) => {
		for (const [el, had] of styled) {
			if (one && el !== one) continue;
			for (const [prop, was] of had.props) {
				if (!ours(el, prop, was)) continue;
				if (was.value) el.style.setProperty(prop, was.value, was.priority);
				else el.style.removeProperty(prop);
			}
			// Read before it goes: a browser can otherwise write the emptied styles back out to the attribute later.
			if (!had.attr && !el.style.length && el.getAttribute('style') !== null) el.removeAttribute('style');
			styled.delete(el);
		}
	};
	const flags = () => {
		node.toggleAttribute('data-so-marquee-paused', on && !!opts.paused);
	};
	// Back to the row as written: no copy, no motion, the element's own styles.
	const still = () => {
		copy?.remove();
		copy = null;
		placed = null;
		node.removeAttribute('data-so-marquee');
		node.removeAttribute('data-so-marquee-reverse');
		unstyle();
	};
	const arrange = () => {
		const rows = [...node.children].filter((el) => el !== copy);
		const next = rows.length === 1 ? rows[0] : null;
		// A row taken away or replaced is let go of, with its own styles back.
		if (row && row !== next) {
			ro?.unobserve(row);
			unstyle(row);
			row = null;
		}
		if (!on || held || !next) return still();
		if (!row) {
			row = next;
			ro.observe(row);
			fresh = false;
		}
		// The row laid out on one line, as it moves, to see whether it is wider than the element. Longhands only, so
		// none of the element's own (overflow-y, say) is taken with them.
		set(node, 'display', 'flex');
		set(node, 'flex-direction', 'row');
		set(node, 'flex-wrap', 'nowrap');
		set(node, 'overflow-x', 'clip');
		set(row, 'flex-grow', '0');
		set(row, 'flex-shrink', '0');
		set(row, 'flex-basis', 'auto');
		set(row, 'width', 'max-content');
		set(row, 'max-width', 'none');
		// Layout sizes, which a scaled element leaves as they are (and the row's own motion never changes).
		const scale = node.offsetWidth ? node.getBoundingClientRect().width / node.offsetWidth || 1 : 1;
		const width = row.getBoundingClientRect().width / scale;
		if (width <= node.clientWidth + 0.5) return still();
		// The row's own gap between its items closes the loop too, so the join never shows.
		const gap = parseFloat(getComputedStyle(row).columnGap) || 0;
		set(node, 'column-gap', gap + 'px');
		const reverse = !!opts.reverse;
		// Turning the other way: where the row's motion has got to, as a share of its cycle, before its length changes.
		const was = placed !== null && placed !== reverse ? track(row) : null;
		const timing = was?.effect?.getComputedTiming();
		const phase = timing?.duration > 0 && typeof was.currentTime === 'number' ? (was.currentTime % timing.duration) / timing.duration : null;
		if (!copy || !fresh || placed !== reverse) {
			copy?.remove();
			copy = row.cloneNode(true);
			copies.add(copy);
			// A picture of the row: never read out, out of the tab order, with no ID or editor marker of its own. A click
			// on it is passed to the row (see \`forward\`), since a visitor sees the copy as often as the row.
			const all = [copy, ...copy.querySelectorAll('*')];
			for (const el of all) for (const { name } of [...el.attributes]) if (name === 'id' || name.startsWith('data-so-')) el.removeAttribute(name);
			for (const el of all) if (el.matches('a[href], area[href], button, input, select, textarea, iframe, summary, [tabindex], [contenteditable]')) el.setAttribute('tabindex', '-1');
			copy.setAttribute('aria-hidden', 'true');
			// Nothing to type into: a press on a field of the copy is a click on the row's field's place, not a field to fill.
			for (const el of all) if (el.matches('input, select, textarea, [contenteditable]')) el.inert = true;
			// A drawing the component made on a canvas is markup's to copy only as a blank canvas: the copy takes the picture.
			const drawn = row.querySelectorAll('canvas');
			copy.querySelectorAll('canvas').forEach((canvas, i) => {
				try {
					canvas.getContext('2d')?.drawImage(drawn[i], 0, 0);
				} catch {
					// A canvas with nothing to copy (no size yet) stays blank.
				}
			});
			// Moving towards the start, the copy follows the row; reversed, it leads, so the row shows first either way.
			if (reverse) row.before(copy);
			else row.after(copy);
			fresh = true;
		}
		// One row and its gap, towards the start of a line as the row runs; reversed, the same track plays backwards.
		const distance = (width + gap) * (getComputedStyle(node).direction === 'rtl' ? -1 : 1);
		const pace = ${MARQUEE_PACE} * ${APPEAR_TIMING.standard.duration} / duration();
		set(node, '--so-marquee-shift', -distance + 'px');
		set(node, '--so-marquee-duration', (Math.abs(distance) / pace).toFixed(2) + 's');
		node.toggleAttribute('data-so-marquee-reverse', reverse);
		node.setAttribute('data-so-marquee', 'moving');
		// A page without the site's stylesheet has nothing to move it: the row as written.
		if (getComputedStyle(row).animationName !== 'so-motion-marquee') return still();
		const moving = track(row);
		// Turned the other way, it goes on from the same picture, at the other end of the track: the row is where the copy
		// was (and the two look alike).
		const cycle = moving?.effect?.getComputedTiming().duration;
		if (phase !== null && cycle > 0) moving.currentTime = ((1 - phase) % 1) * cycle;
		placed = reverse;
		// A copy made afresh while the row moves starts where the row is, so the two stay one track.
		const copied = track(copy);
		if (moving && copied && copied.currentTime !== moving.currentTime) copied.currentTime = moving.currentTime;
	};
	// An element's own motion along the track (not a transition of its colour, say).
	const track = (el) => el.getAnimations?.().find((a) => a.animationName === 'so-motion-marquee');
	const inCopy = (n) => {
		for (; n; n = n.parentNode) if (copies.has(n)) return true;
		return false;
	};
	// Whether the page has changed the element: the row's content or styles (copied afresh) or anything else of it
	// (measured again). What this does itself is taken out as it does it (see \`measure\`), its flags here; changes inside
	// a copy, or to what has since left the element, are passed over.
	const sort = (records) => {
		let page = false;
		for (const r of records) {
			if (inCopy(r.target) || !node.contains(r.target)) continue;
			if (r.type === 'attributes' && r.target === node && r.attributeName.startsWith('data-so-marquee')) continue;
			if (r.target !== node || r.type === 'childList') fresh = false;
			page = true;
		}
		return page;
	};
	const measure = () => {
		frame = 0;
		// The page's changes so far; then this lays the row out, and passes over its own changes.
		if (mo) sort(mo.takeRecords());
		arrange();
		mo?.takeRecords();
	};
	const queue = () => {
		if (!frame) frame = requestAnimationFrame(measure);
	};
	const changed = (records) => {
		if (sort(records)) queue();
	};
	// The row's own element in the same place as one in the copy, while the copy is up to date.
	const twinOf = (el) => {
		// The page's changes so far: a copy the page has just changed the row under stands for nothing.
		if (mo) changed(mo.takeRecords());
		if (!copy || !row || !fresh || !copy.contains(el)) return null;
		const path = [];
		for (let n = el; n !== copy; n = n.parentNode) path.unshift(Array.prototype.indexOf.call(n.parentNode.childNodes, n));
		let twin = row;
		for (const i of path) twin = twin?.childNodes[i];
		return twin instanceof Element ? twin : null;
	};
	// A click on the copy is a click on the row's own element in the same place, so what the component does with it
	// (its handlers are not copied with the markup) happens either way. One the page has already handled is left at that.
	const forward = (e) => {
		if (!copy || !(e.target instanceof Node) || !copy.contains(e.target)) return;
		const twin = e.defaultPrevented ? null : twinOf(e.target);
		e.preventDefault();
		e.stopImmediatePropagation();
		twin?.dispatchEvent(new e.constructor(e.type, e));
	};
	// Keyboard focus inside holds the row still, as written, so what has focus is in view. A click's focus does not:
	// the row is already still under the pointer, and moving it would take the link from under the click.
	const keyboard = (el) => el instanceof Element && el.matches(':focus-visible');
	const focused = (e) => {
		if (held || inCopy(e.target) || !keyboard(e.target)) return;
		held = true;
		queue();
	};
	const blurred = (e) => {
		if (e.relatedTarget instanceof Node && node.contains(e.relatedTarget)) return;
		if (!held) return;
		held = false;
		queue();
	};
	const start = () => {
		on = true;
		held = keyboard(document.activeElement) && node.contains(document.activeElement);
		flags();
		ro = new ResizeObserver(queue);
		ro.observe(node);
		mo = new MutationObserver(changed);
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
		flags();
	};
	if (typeof ResizeObserver !== 'function' || typeof MutationObserver !== 'function') return {};
	node.addEventListener('focusin', focused);
	node.addEventListener('focusout', blurred);
	node.addEventListener('click', forward, true);
	const unwatch = watch((allowed) => (allowed ? start() : stop()));
	return {
		update(next) {
			const turned = !!(next || {}).reverse !== !!opts.reverse;
			opts = next || {};
			flags();
			if (turned && on) queue();
		},
		destroy() {
			unwatch();
			stop();
			node.removeEventListener('focusin', focused);
			node.removeEventListener('focusout', blurred);
			node.removeEventListener('click', forward, true);
		}
	};
}
`;
}
