/**
 * The carousel helper (`ElementNode.carousel`), written into every site's runtime folder beside the other helpers. A
 * carousel is plain HTML and CSS first: its list scrolls sideways and stops at each slide by touch, trackpad, scroll
 * bar or keyboard, and prints as a stack. The script adds what only it can: the Previous and Next buttons and the
 * count of the slides showing. With scripting turned off there is no strip: the slides wrap into rows.
 */

/** Where a carousel is: what it measures on the page, which slides show and where its buttons go. */
export const CAROUSEL_JS = String.raw`/**
 * Where a carousel is (see Carousel.svelte): the slides that show and where its Previous and Next buttons go. Every
 * distance is measured along the list from the side it starts on, so a right-to-left list works the same way.
 */

/**
 * The list as it is laid out now: where each slide starts and how wide it is, how far the list has scrolled (at),
 * how much of it shows (size) and how far it can scroll (max), all in the list's own units, as it scrolls, and where
 * it shows as its slides are measured (shows), which is what view() counts against.
 */
export function measure(list) {
	const f = frame(list);
	const slides = [];
	for (const el of list.children) {
		const r = el.getBoundingClientRect();
		if (r.width > 0) slides.push(along(f, r));
	}
	return {
		rtl: f.rtl,
		at: f.at,
		size: list.clientWidth,
		max: Math.max(0, list.scrollWidth - list.clientWidth),
		// Scaled, the list is measured as it is laid out, which is where it shows.
		shows: f.k === 1 ? along(f, f.drawn) : { start: f.at, size: list.clientWidth },
		slides
	};
}

/** Where an element inside the list is along it, as measure() places a slide: where it starts and how wide it is. */
export function place(list, el) {
	return along(frame(list), el.getBoundingClientRect());
}

function frame(list) {
	const rtl = getComputedStyle(list).direction === 'rtl';
	const box = list.getBoundingClientRect();
	// A list drawn larger or smaller than it is laid out (a scale on it or around it) is measured as it is laid out.
	// Within a percent of 1 it is not scaled: its laid-out width is only rounded to a whole pixel.
	const scale = list.offsetWidth ? box.width / list.offsetWidth : 1;
	const k = scale > 0 && Math.abs(scale - 1) >= 0.01 ? scale : 1;
	const left = box.left + list.clientLeft * k;
	const right = left + list.clientWidth * k;
	// The list's edges as drawn. Unscaled, its slides are measured as drawn and its edges as laid out, which is where
	// they stop, but a slide that shows whole is only measured whole against these.
	const d = scale > 0 ? scale : 1;
	const dl = box.left + list.clientLeft * d;
	const drawn = { left: dl, right: dl + list.clientWidth * d, width: list.clientWidth * d };
	// A right-to-left list scrolls to negative positions.
	return { rtl, k, left, right, drawn, at: Math.abs(list.scrollLeft) };
}

function along(f, r) {
	return { start: (f.rtl ? f.right - r.right : r.left - f.left) / f.k + f.at, size: r.width / f.k };
}

/**
 * Which slides show: each one wholly in view (or, wider than the list, filling all of it), or else the one that shows
 * most, and whether the list can scroll back or forward. A slide that only peeks in at the end of the row, so the
 * reader can see there is more, is not counted. A pixel either way is rounding, not a slide.
 */
export function view(m) {
	// Where the list shows as its slides are measured (measure()), or, left out, from where it has scrolled to.
	const from = m.shows ? m.shows.start : m.at;
	const width = m.shows ? m.shows.size : m.size;
	const end = from + width;
	const shown = [];
	let best = -1;
	let most = -Infinity;
	m.slides.forEach((s, i) => {
		const seen = Math.min(s.start + s.size, end) - Math.max(s.start, from);
		if (seen >= Math.min(s.size, width) - 1) shown.push(i);
		if (seen > most) {
			most = seen;
			best = i;
		}
	});
	if (!shown.length && best >= 0) shown.push(best);
	return {
		total: m.slides.length,
		first: shown.length ? shown[0] : 0,
		last: shown.length ? shown[shown.length - 1] : 0,
		scrolls: m.max > 1,
		back: m.at > 1,
		forward: m.at < m.max - 1
	};
}

/**
 * What the count says, in the page's wording (visitor-text.js, whose fill() puts the numbers in): "Slide 2 of 5", or
 * "Slides 2–4 of 5" while several show.
 */
export function status(v, text, fill) {
	if (!v.total) return '';
	if (v.first === v.last) return fill(text.carouselOne, { index: v.first + 1, count: v.total });
	return fill(text.carouselMany, { first: v.first + 1, last: v.last + 1, count: v.total });
}

/**
 * Where a step goes: to the start of the next slide (dir 1) or the previous one (-1), as far as the list scrolls,
 * or to its very end (Infinity) or start (-Infinity). Null when the list is already there.
 */
export function step(m, dir) {
	if (dir > 0 ? m.at >= m.max - 1 : m.at <= 1) return null;
	if (dir === Infinity) return m.max;
	if (dir === -Infinity) return 0;
	const stops = m.slides.map((s) => Math.min(m.max, Math.max(0, s.start)));
	if (dir > 0) return stops.filter((s) => s > m.at + 1).reduce((a, b) => Math.min(a, b), m.max);
	return stops.filter((s) => s < m.at - 1).reduce((a, b) => Math.max(a, b), 0);
}

/**
 * Where the list goes to show the whole of what has focus inside a slide (target), so its focus ring and words show:
 * to the start of its slide when that shows all of the target, as a step would, or else as near the target's start as
 * stays within its slide, which is where a slide wider than the list stops. Null when all of it already shows. A pixel
 * either way is rounding.
 */
export function reveal(m, slide, target) {
	const fits = (at, box) => box.start >= at - 1 && box.start + box.size <= at + m.size + 1;
	if (fits(m.at, target)) return null;
	const to = (start) => Math.min(m.max, Math.max(0, start));
	if (fits(to(slide.start), target)) return to(slide.start);
	// Never past the target's start, and never so far back that its end is out of view, unless it is wider than the list.
	const least = Math.min(target.start, target.start + target.size - m.size);
	return to(Math.max(least, Math.min(target.start, slide.start + slide.size - m.size)));
}
`;

/**
 * The carousel's list and its controls. The generator passes it the list's classes, name, anchor and (in the editor)
 * the attributes that find it, and renders the slides inside it.
 */
export const CAROUSEL_SVELTE = String.raw`<script>
	/**
	 * A carousel (ElementNode.carousel): a list that scrolls sideways and stops at each slide, by touch, trackpad,
	 * scroll bar or keyboard. Once the script runs it adds Previous and Next buttons and says which slides show. The buttons, and the arrow keys, Home and End while the list has focus,
	 * move a slide at a time, at once for a visitor who asks for reduced motion. Tab onto a slide brings all of it into
	 * view. Printed, the slides stack down the page. With scripting turned off, they wrap into rows.
	 * What it says (the buttons, the count and the list's name when it has none) is in the language of the page.
	 */
	import { onMount } from 'svelte';
	import { measure, place, reveal, status, step, view } from './carousel.js';
	import { fill, visitorText } from './visitor-text.js';

	let { children, class: className = '', id = undefined, 'aria-label': label = undefined, ...rest } = $props();
	const uid = $props.id();
	// The carousel's own words, in the language of the page.
	const text = visitorText();
	const listId = $derived(id || 'so-carousel-' + uid);
	let list = $state();
	// Until the script has measured it, the list is not taken to scroll, so the page as the server writes it has no
	// tab stop on a list that fits (#2334). Without the script, a browser that makes a scrolling list reachable by
	// keyboard on its own does so; once measured, a list that scrolls takes focus itself.
	let shown = $state({ total: 0, first: 0, last: 0, scrolls: false, back: false, forward: false });
	let said = $state('');
	let ready = $state(false);
	let frame = 0;
	let settle = 0;
	// Where the step under way is going, so a second press before it arrives goes on from there.
	let aim = null;
	// The element inside the list that keyboard focus has just reached, brought into view on the next frame.
	let focused = null;
	let reach = 0;

	function update() {
		frame = 0;
		if (!list) return;
		const m = measure(list);
		// A step that has arrived is over: the next one goes on from where the list is.
		if (aim !== null && Math.abs(m.at - aim) <= 1) aim = null;
		shown = view(m);
		// The count changes once the list comes to rest, so a screen reader hears where it stopped, not each slide passed.
		if (!settle) said = status(shown, text(), fill);
	}

	function schedule() {
		if (!frame) frame = requestAnimationFrame(update);
	}

	function scrolled() {
		schedule();
		clearTimeout(settle);
		settle = setTimeout(() => {
			settle = 0;
			aim = null;
			schedule();
		}, 150);
	}

	function go(dir) {
		if (!list) return;
		const m = measure(list);
		const to = step(aim === null ? m : { ...m, at: aim }, dir);
		if (to === null) return;
		// Asked at each step, so a change of the setting applies at once.
		const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
		list.scrollTo({ left: m.rtl ? -to : to, behavior: reduce ? 'instant' : 'smooth' });
		aim = reduce ? null : to;
		if (aim !== null) scrolled();
	}

	// A browser scrolls a focused link into view only when none of it shows, so Tab onto the slide peeking in at the
	// edge would leave most of it, its focus ring and its caption, out of view. Focus from the keyboard brings all of it
	// into view at once, as the browser's own focus scroll does, after the browser has had its turn; a click on the edge
	// of a slide leaves the list where it is.
	function focusin(event) {
		if (event.target === list || !event.target.matches(':focus-visible')) return;
		focused = event.target;
		if (!reach) reach = requestAnimationFrame(bring);
	}

	function bring() {
		reach = 0;
		const target = focused;
		focused = null;
		// Focus has moved on, or out of the list, since.
		if (!list || !target || document.activeElement !== target || !list.contains(target)) return;
		const slide = [...list.children].find((el) => el.contains(target));
		if (!slide) return;
		const m = measure(list);
		const box = place(list, slide);
		const own = place(list, target);
		// Where a step still under way is going counts too: focus wins over a step that would take it out of view.
		const to = reveal(m, box, own) ?? (aim === null ? null : reveal({ ...m, at: aim }, box, own));
		if (to === null) return;
		list.scrollTo({ left: m.rtl ? -to : to, behavior: 'instant' });
		aim = null;
	}

	// The arrow keys on the list itself; on a link inside it they keep doing what they do there.
	function keydown(event) {
		if (event.target !== list || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
		const back = getComputedStyle(list).direction === 'rtl' ? 'ArrowRight' : 'ArrowLeft';
		const dir = event.key === 'Home' ? -Infinity : event.key === 'End' ? Infinity : event.key === back ? -1 : event.key === 'ArrowLeft' || event.key === 'ArrowRight' ? 1 : 0;
		if (!dir) return;
		event.preventDefault();
		go(dir);
	}

	onMount(() => {
		const el = list;
		// Another width, a slide added or removed, or an image loaded changes what shows.
		const sizes = new ResizeObserver(schedule);
		const watch = () => {
			sizes.disconnect();
			sizes.observe(el);
			for (const slide of el.children) sizes.observe(slide);
		};
		const slides = new MutationObserver(() => {
			watch();
			schedule();
		});
		watch();
		slides.observe(el, { childList: true });
		// A new width can change the space between slides without changing any of their sizes.
		window.addEventListener('resize', schedule);
		ready = true;
		update();
		// Focus the keyboard put on a slide before the script ran (the page was still loading) is brought into view too.
		const active = document.activeElement;
		if (active && active !== el && el.contains(active) && active.matches(':focus-visible')) {
			focused = active;
			reach = requestAnimationFrame(bring);
		}
		return () => {
			sizes.disconnect();
			slides.disconnect();
			window.removeEventListener('resize', schedule);
			cancelAnimationFrame(frame);
			cancelAnimationFrame(reach);
			clearTimeout(settle);
			frame = 0;
			reach = 0;
			settle = 0;
		};
	});
</script>

<div class="so-carousel">
	<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
	<ul
		{...rest}
		bind:this={list}
		id={listId}
		class={['so-carousel__list', className]}
		aria-label={label || text().carouselLabel}
		tabindex={shown.scrolls ? 0 : undefined}
		onscroll={scrolled}
		onkeydown={keydown}
		onfocusin={focusin}
	>
		{@render children?.()}
	</ul>
	{#if ready && shown.scrolls && shown.total}
		<div class="so-carousel__controls">
			<p class="so-carousel__status" role="status">{said}</p>
			<button type="button" class="so-carousel__step" aria-controls={listId} aria-disabled={!shown.back} onclick={() => go(-1)}>
				<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 18-6-6 6-6" /></svg>
				<span class="so-visually-hidden">{text().carouselPrevious}</span>
			</button>
			<button type="button" class="so-carousel__step" aria-controls={listId} aria-disabled={!shown.forward} onclick={() => go(1)}>
				<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 18 6-6-6-6" /></svg>
				<span class="so-visually-hidden">{text().carouselNext}</span>
			</button>
		</div>
	{/if}
</div>

<style>
	.so-carousel {
		display: flex;
		flex-direction: column;
		gap: 1rem;
		min-width: 0;
		max-width: 100%;
	}
	/* One row that scrolls sideways and stops at the start of each slide. Weightless, so whatever the design sets on
	   the list or its slides (hiding them, their overflow) wins. */
	:global(:where(.so-carousel__list)) {
		display: flex;
		min-width: 0;
		max-width: 100%;
		overflow-x: auto;
		overflow-y: hidden;
		overscroll-behavior-x: contain;
		scroll-snap-type: x mandatory;
	}
	:global(:where(.so-carousel__list) > *) {
		flex: none;
		min-width: 0;
		scroll-snap-align: start;
	}
	/* What is inside draws its focus ring inside itself, where the scrolling box shows all of it. */
	.so-carousel__list :global(:focus-visible) {
		outline-offset: -3px;
	}
	.so-carousel__controls {
		display: flex;
		align-items: center;
		gap: 0.5rem;
	}
	.so-carousel__status {
		margin-inline-end: auto;
		font-variant-numeric: tabular-nums;
	}
	.so-carousel__step {
		cursor: pointer;
	}
	.so-carousel__step[aria-disabled='true'] {
		cursor: default;
		opacity: 0.4;
	}
	.so-carousel__step svg {
		display: block;
		width: 1.25rem;
		height: 1.25rem;
		fill: none;
		stroke: currentColor;
		stroke-width: 2;
		stroke-linecap: round;
		stroke-linejoin: round;
	}
	.so-carousel__step:dir(rtl) svg {
		transform: scaleX(-1);
	}
	/* With scripting turned off there are no buttons, and Tab would leave a slide at the edge of a strip mostly out of
	   view, so the list does not scroll: every slide shows, wrapped into rows at the widths the design gives them. A
	   slide wider than the list is narrowed to it, and a list the design made a grid fills in rows too. On screen only:
	   print has its own rules below. */
	@media screen and (scripting: none) {
		:global(:where(.so-carousel__list)) {
			flex-wrap: wrap !important;
			grid-auto-flow: row !important;
			height: auto !important;
			max-height: none !important;
			overflow: visible !important;
			scroll-snap-type: none;
		}
		:global(:where(.so-carousel__list) > *) {
			flex-shrink: 1 !important;
			min-width: 0 !important;
		}
	}
	/* Printed, every slide shows, one below the other, as wide as the list, and the buttons, which only work on screen,
	   are left out. The row wraps rather than changing what kind of box the list is, so a list the design hides
	   stays hidden. */
	@media print {
		:global(:where(.so-carousel__list)) {
			flex-wrap: wrap !important;
			overflow: visible !important;
			scroll-snap-type: none;
		}
		:global(:where(.so-carousel__list) > *) {
			width: 100% !important;
		}
		.so-carousel__controls {
			display: none !important;
		}
	}
</style>
`;
