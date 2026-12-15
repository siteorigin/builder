<script>
	/**
	 * The plaque: a photograph of a place or a moment, with a solid panel standing on its foot that carries the eyebrow
	 * over an engraved line, the heading, supporting text, an optional ledger of routes, one primary action and an arrow
	 * link. The panel's words never depend on the picture: never text over a darkened photograph, never a split.
	 *
	 * Six stances. Laid: the heading large on the deep ground, the photograph laid across the whole page beneath it, and
	 * the routes side by side along its foot, for a picture of one long thing seen from above. Doors: on the deep ground, the heading over the routes, each route a tall panel of its own with the
	 * photograph standing beside them as a third. Standing: the panel stands on the photograph's foot, with the picture above and beside it. Column:
	 * it runs the photograph's whole height, the words in the middle of its height. Statement: the heading
	 * crosses the page above the photograph, and the panel below it holds the rest. Band: a low panel the width of the page's
	 * content lies along the photograph's foot, the heading at its start and the rest beside it, so the picture shows whole. On phones the photograph is a band
	 * and the panel stands forward of its foot; with no photograph the panel's words stand alone on its own ground.
	 *
	 * Up to two more photographs can crossfade slowly behind the panel (over two seconds, ten or fifteen seconds apart). They wait
	 * until the first has loaded, stand still in the editor, for visitors who ask for less motion and without scripts,
	 * and a visible button pauses them (WCAG 2.2.2). Keyboard focus moving into the panel, the button included, stops
	 * them too; only the button starts them again, and its name says what it will do (Pause or Play).
	 *
	 * The tone is the plaque's own material: deep (the theme's dark ground), linen or paper. The panel carries the tone
	 * class itself, so its links and buttons take that ground's colours from the theme.
	 */
	import { onMount } from 'svelte';
	import { has } from '../runtime/util.js';
	import SoImage from '../runtime/Image.svelte';
	import SoLink from '../runtime/Link.svelte';

	let {
		eyebrow = 'Independent financial planning',
		heading = 'Advice for your family, now and in the years ahead',
		headingLevel = 'h1',
		headingEntrance = 'none',
		lead = 'We plan for retirement, protect what you have built and help you pass it on, one step at a time.',
		primaryLabel = '',
		primaryLink = null,
		secondaryLabel = '',
		secondaryLink = null,
		image = { src: null, alt: '' },
		routes = [],
		photographs = 'ten',
		moreImages = [],
		pauseLabel = 'Pause the photographs',
		playLabel = 'Play the photographs',
		variant_tone = 'inverse',
		variant_layout = 'default',
		variant_stance = 'standing',
		so_text,
		so_editing,
		so_o = undefined,
		so_px = undefined,
		so_id = undefined,
		so_appear = undefined,
		so_stagger = undefined,
		so_eager = false,
		class: className = ''
	} = $props();

	const interval = $derived(photographs === 'fifteen' ? 15000 : 10000);
	/** How long a photograph takes to fade in (the transition below). */
	const FADE = 2000;
	const tone = $derived(['inverse', 'muted', 'default'].includes(variant_tone) ? variant_tone : 'inverse');
	const ways = $derived((Array.isArray(routes) ? routes : []).filter((route) => has(route?.label)));
	const hasPhoto = $derived(has(image));
	// Without doors to open or a picture to stand a band on, use the ordinary plaque.
	const stance = $derived.by(() => {
		if (variant_stance === 'doors' && !ways.length) return 'standing';
		if (variant_stance === 'band' && !hasPhoto) return 'standing';
		return ['standing', 'column', 'band', 'statement', 'doors', 'laid'].includes(variant_stance) ? variant_stance : 'standing';
	});
	const headed = $derived(stance === 'statement' || stance === 'doors' || stance === 'laid');
	const hasActions = $derived((has(primaryLabel) && (so_editing || has(primaryLink))) || (has(secondaryLabel) && (so_editing || has(secondaryLink))));
	const hasPanel = $derived((!headed && (has(eyebrow) || has(heading))) || has(lead) || hasActions || ways.length > 0);
	// A cleared main picture leaves the page type-led. The other pictures stay available in the editor.
	const slides = $derived.by(() => {
		if (!hasPhoto) return [];
		if (photographs === 'still' || !Array.isArray(moreImages)) return [image];
		return [image, ...moreImages.filter((item) => has(item?.image)).map((item) => item.image)];
	});

	let reduced = $state(true);
	let started = $state(false);
	let playing = $state(true);
	let current = $state(0);
	let previous = $state(0);

	const rotates = $derived(slides.length > 1 && !reduced && !so_editing);
	/** Photographs that may take turns once the page runs: the control's row is kept from the first paint, so nothing moves. */
	const gallery = $derived(slides.length > 1 && !so_editing);
	const controlLabel = $derived(playing ? (has(pauseLabel) ? pauseLabel : 'Pause the photographs') : (has(playLabel) ? playLabel : 'Play the photographs'));
	// On a column the visible part of the image runs only as far as the plaque. Crop to that space.
	const columnPicture = $derived(stance === 'column' && hasPhoto && (hasPanel || gallery));
	// The clock starts with the page, so the first change comes after one interval; the other photographs load at 3s.
	const moving = $derived(rotates && playing);

	onMount(() => {
		const query = window.matchMedia('(prefers-reduced-motion: reduce)');
		const apply = () => {
			reduced = query.matches;
			if (reduced) current = previous = 0;
		};
		apply();
		query.addEventListener('change', apply);
		// The other photographs load once the first has had the network to itself.
		const wait = window.setTimeout(() => (started = true), 3000);
		return () => {
			window.clearTimeout(wait);
			query.removeEventListener('change', apply);
		};
	});

	$effect(() => {
		if (!moving) return;
		let release;
		const timer = window.setInterval(() => {
			previous = current;
			current = (current + 1) % slides.length;
			// Once the fade is over the outgoing photograph lets go, so whichever comes in next starts from nothing and
			// fades too, the way back to the first included.
			window.clearTimeout(release);
			release = window.setTimeout(() => (previous = current), FADE + 100);
		}, interval);
		return () => {
			window.clearInterval(timer);
			window.clearTimeout(release);
		};
	});

	$effect(() => {
		if (so_editing || current >= slides.length) current = previous = 0;
	});

	function onFocusIn(event) {
		const target = event.target;
		if (!(target instanceof HTMLElement)) return;
		if (playing && target.matches(':focus-visible')) playing = false;
	}
</script>

{#snippet words()}
	{#if has(eyebrow)}<p data-so-text={so_text?.('eyebrow')} class={['hero__eyebrow', so_o?.eyebrow]}>{eyebrow}</p>{/if}
{/snippet}
{#snippet title()}
	{#if has(heading)}
		<svelte:element
			this={headingLevel}
			data-so-text={so_text?.('heading')}
			data-appear={headingEntrance === 'words' ? 'words' : undefined}
			class={['hero__heading', so_o?.heading]}
		>{heading}</svelte:element>
	{/if}
{/snippet}

{#snippet slidesInFrame()}
	{#each slides as slide, index (index)}
		{#if index === 0 || (rotates && started)}
			<SoImage
				image={slide}
				aria-hidden={index > 0 ? 'true' : undefined}
				eager={index === 0 && so_eager}
				sizes={columnPicture ? '(min-width: 768px) 66vw, 100vw' : '100vw'}
				frame={index === 0 ? so_px?.media : undefined}
				class={[
					'hero__media',
					slide.width > 0 && slide.height > slide.width && 'hero__media--portrait',
					index === current && 'hero__media--current',
					index === previous && index !== current && 'hero__media--previous',
					so_o?.media
				]}
			/>
		{/if}
	{/each}
{/snippet}

{#snippet box()}
	<div class={['hero__container', so_o?.container]}>
		{#if columnPicture}
			<figure class="hero__figure">{@render slidesInFrame()}</figure>
		{/if}
		<div class={['hero__panel', `hero__panel--tone-${tone}`, so_o?.content]}>
			{#if (!headed && has(eyebrow)) || gallery}
				<div class={['hero__top', gallery && 'hero__top--gallery', rotates && 'hero__top--control']}>
					{#if !headed}{@render words()}{/if}
					{#if rotates}
						<button
							type="button"
							class="hero__control"
							data-hero-control
							aria-label={controlLabel}
							onclick={() => (playing = !playing)}
						>
							{#if playing}
								<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M5 3.5v9M11 3.5v9" /></svg>
							{:else}
								<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M5.5 3.5l7 4.5-7 4.5z" /></svg>
							{/if}
						</button>
					{/if}
				</div>
			{/if}
			{#if !headed}{@render title()}{/if}
			{#if has(lead)}<p data-so-text={so_text?.('lead')} class={['hero__lead', so_o?.lead]}>{lead}</p>{/if}
			{#if ways.length}
				<ul role="list" class={['hero__routes', so_o?.routes]}>
					{#each routes as route (route.id)}
						{#if has(route.label)}
							<li class={['hero__route', so_o?.route]}>
								<SoLink link={route.link} appearance="plain" class="hero__route-link"><span data-so-text={so_text?.('routes.label', route.id)}>{route.label}</span></SoLink>
								{#if has(route.text)}<p data-so-text={so_text?.('routes.text', route.id)} class="hero__route-text">{route.text}</p>{/if}
							</li>
						{/if}
					{/each}
				</ul>
			{/if}
			{#if hasActions}
				<div class={['hero__actions', so_o?.actions]}>
					{#if has(primaryLabel)}
						<SoLink data-so-text={so_text?.('primaryLabel')} link={primaryLink} appearance="primary" class={['hero__action', so_o?.action]}>{primaryLabel}</SoLink>
					{/if}
					{#if has(secondaryLabel)}
						<SoLink data-so-text={so_text?.('secondaryLabel')} link={secondaryLink} appearance="text" class={['hero__action', so_o?.secondaryAction]}>{secondaryLabel}</SoLink>
					{/if}
				</div>
			{/if}
		</div>
	</div>
{/snippet}

<section
	class={[
		'hero',
		'so-section',
		`hero--tone-${tone}`,
		`hero--layout-${variant_layout}`,
		`hero--stance-${stance}`,
		hasPhoto && 'hero--photo',
		so_o?.root,
		className
	]}
	id={so_id}
	data-appear={so_appear}
	data-appear-stagger={so_stagger}
	onfocusin={onFocusIn}
>
	{#if headed && (has(eyebrow) || has(heading))}
		<div class={['hero__statement', so_o?.statement]}>
			{@render words()}
			{@render title()}
		</div>
	{/if}
	<div class={['hero__stage', so_o?.stage]}>
		{#if hasPhoto && !columnPicture}
			<figure class={['hero__figure', so_o?.figure, stance === 'laid' && so_o?.laidPicture]}>
				{@render slidesInFrame()}
			</figure>
		{/if}
		{#if hasPanel || gallery}
			{#if stance === 'doors' && hasPhoto}
				<div class={['hero__doors', so_o?.doorsColumn]}>{@render box()}</div>
			{:else}
				{@render box()}
			{/if}
		{/if}
	</div>
</section>

<style>
	.hero {
		position: relative;
		isolation: isolate;
		display: grid;
		align-content: center;
	}
	.hero--tone-inverse {
		background-color: var(--so-color-inverse);
		color: var(--so-color-on-inverse);
	}
	.hero--tone-muted {
		background-color: var(--so-color-surface-alt);
		color: var(--so-color-text);
	}
	.hero--tone-default {
		background-color: var(--so-color-background);
		color: var(--so-color-text);
	}
	/* Standing on a photograph, or under a statement, the plaque is an object on the page's linen rather than the ground
	   of the whole section. */
	.hero:where(.hero--photo, .hero--stance-statement) {
		background-color: var(--so-color-surface-alt);
		color: var(--so-color-text);
	}
	.hero__stage {
		--hero-doors: 5;
		position: relative;
		display: grid;
		min-width: 0;
	}

	/* The photograph: a band above the panel on phones, the whole section behind it from tablet up. */
	.hero__figure {
		--hero-laid-shape: 3.4;
		position: relative;
		margin: 0;
		aspect-ratio: 4 / 3;
		isolation: isolate;
		overflow: hidden;
	}
	:where(.hero__figure) :global(.hero__media) {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		object-fit: cover;
		/* The picture's subject is taken to stand clear of the plaque, on the other side from it. */
		object-position: 85% 55%;
		opacity: 0;
	}
	:where(.hero--layout-plaque-end:dir(ltr) .hero__figure, .hero--layout-default:dir(rtl) .hero__figure) :global(.hero__media) {
		object-position: 15% 45%;
	}
	:where(.hero__figure) :global(.hero__media:where(.hero__media--current, .hero__media--previous)) {
		opacity: 1;
	}
	:where(.hero__figure) :global(.hero__media--previous) {
		z-index: 1;
	}
	:where(.hero__figure) :global(.hero__media--current) {
		z-index: 2;
	}
	@media (prefers-reduced-motion: no-preference) {
		:where(.hero__figure) :global(.hero__media--current) {
			transition: opacity 2000ms cubic-bezier(0.2, 0, 0, 1);
		}
	}

	.hero__container {
		--hero-split: 6;
		position: relative;
		z-index: 3;
		width: 100%;
		max-width: calc(var(--so-container-content) + 2 * var(--so-container-gutter));
		margin-inline: auto;
		padding-inline: var(--so-container-gutter);
	}

	.hero__panel {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		padding: var(--so-space-plaque, var(--so-space-2xl));
		background-color: var(--hero-ground);
		color: var(--hero-ink);
		/* The line engraved just inside the plaque's edge, where the theme's look has one. */
		outline: var(--so-border-plaque, 0 solid transparent);
		outline-offset: calc(-1 * var(--so-space-xs));
	}
	:where(.hero__panel--tone-inverse) {
		--hero-ground: var(--so-color-inverse);
		--hero-ink: var(--so-color-on-inverse);
		--hero-mark: var(--so-color-accent);
	}
	:where(.hero__panel--tone-muted) {
		--hero-ground: var(--so-color-surface-alt);
		--hero-ink: var(--so-color-text);
		--hero-mark: var(--so-color-brand);
	}
	:where(.hero__panel--tone-default) {
		--hero-ground: var(--so-color-background);
		--hero-ink: var(--so-color-text);
		--hero-mark: var(--so-color-brand);
	}

	/* The label stands over an engraved line the width of the plaque, as a name over its particulars; the control, where
	   there is one, sits at the line's end. */
	.hero__top {
		display: flex;
		align-items: flex-end;
		justify-content: space-between;
		gap: var(--so-space-md);
		align-self: stretch;
		margin-block-end: var(--so-space-lg);
		padding-block-end: var(--so-space-sm);
		border-block-end: 1px solid color-mix(in srgb, currentColor 34%, transparent);
	}
	/* Room for the pause control only where there is one, so a still plaque's eyebrow sits as close under its top edge as the
	   actions sit over its foot. */
	.hero__top--control {
		min-height: 2rem;
	}
	@media (prefers-reduced-motion: no-preference) {
		.hero__top:where(.hero__top--gallery) {
			min-height: 2rem;
		}
	}
	/* Where the photographs stand still and there is no eyebrow, the row has nothing to hold. */
	@media (prefers-reduced-motion: reduce) {
		.hero__top:where(:not(:has(*))) {
			display: none;
		}
	}
	.hero__eyebrow {
		color: var(--hero-mark);
		font-family: var(--so-text-eyebrow-family);
		font-size: var(--so-text-eyebrow-size);
		font-weight: var(--so-text-eyebrow-weight);
		line-height: var(--so-text-eyebrow-line-height);
		letter-spacing: var(--so-text-eyebrow-tracking);
		text-transform: var(--so-text-eyebrow-transform);
	}
	/* A quiet square with a fingertip-sized target around it, on the panel's own ground so it reads on any photograph. */
	.hero__control {
		position: relative;
		display: inline-grid;
		place-items: center;
		flex: none;
		width: 2rem;
		height: 2rem;
		margin-inline-start: auto;
		padding: 0;
		border: 1px solid color-mix(in srgb, currentColor 50%, transparent);
		border-radius: var(--so-radius-sm);
		background: none;
		color: inherit;
		cursor: pointer;
	}
	/* The hit area reaches 44px around the 32px box. */
	.hero__control::before {
		content: '';
		position: absolute;
		inset: -0.375rem;
	}
	.hero__control svg {
		fill: currentColor;
		stroke: currentColor;
		stroke-width: 1.75;
		stroke-linecap: round;
		stroke-linejoin: round;
	}
	@media (hover: hover) {
		.hero__control:where(:hover) {
			border-color: currentColor;
		}
	}

	.hero__heading {
		max-width: 16em;
		text-wrap: balance;
		font-family: var(--so-text-display-family);
		font-size: var(--so-text-display-size);
		font-weight: var(--so-text-display-weight);
		line-height: var(--so-text-display-line-height);
		letter-spacing: var(--so-text-display-tracking);
	}
	.hero__lead {
		max-width: 32em;
		margin-block-start: var(--so-space-lg);
		font-family: var(--so-text-lead-family);
		font-size: var(--so-text-lead-size);
		font-weight: var(--so-text-lead-weight);
		line-height: var(--so-text-lead-line-height);
		letter-spacing: var(--so-text-lead-tracking);
	}
	:where(.hero__panel) > :is(.hero__lead, .hero__actions):where(:first-child) {
		margin-block-start: 0;
	}
	/* The routes: a ledger inside the plaque, each a serif line that leads somewhere, the whole row its target. */
	.hero__routes {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		align-self: stretch;
		margin: var(--so-space-lg) 0 0;
		padding: 0;
		list-style: none;
		border-block-start: 1px solid currentColor;
	}
	.hero__routes:where(:first-child) {
		margin-block-start: 0;
		border-block-start: 0;
	}
	.hero__route {
		position: relative;
		padding-block: var(--so-space-sm);
		border-block-end: 1px solid color-mix(in srgb, currentColor 24%, transparent);
	}
	:where(.hero__route) :global(.hero__route-link) {
		--hero-inset: max(0px, (2.75rem - 1lh) / 2);
		min-height: 2.75rem;
		/* The arrow's room: its gap and its 0.8em glyph. */
		padding-inline-end: calc(var(--so-space-md) + 0.8em);
		/* No narrower than its longest word and the arrow's room, so a word too long for the column carries the arrow past
		   it, as the flex row did, rather than running under it. */
		min-inline-size: min-content;
		margin-block: calc(-1 * var(--hero-inset));
		padding-block: var(--hero-inset);
		display: block;
		color: inherit;
		font-family: var(--so-text-h3-family);
		font-size: var(--so-text-h3-size);
		font-weight: var(--so-text-display-weight);
		line-height: var(--so-text-h3-line-height);
		letter-spacing: var(--so-text-h3-tracking);
		text-decoration: none;
		text-decoration-thickness: 1px;
		text-underline-offset: 0.18em;
	}
	:where(.hero__route) :global(a.hero__route-link::after) {
		content: '';
		position: absolute;
		inset: 0;
	}
	/* Floated to the row's end, out of the words' flow, so no underline reaches it. It comes first, so it sits at the
	   first line's end, on that line's baseline (its line as tall as the title's); its margins cancel its width, so it
	   is drawn in the room the link keeps at its end and the words' lines keep their whole measure. */
	:where(.hero__route) :global(a.hero__route-link::before) {
		content: '\2192';
		content: '\2192' / '';
		float: inline-end;
		inline-size: 1em;
		margin-inline: var(--so-space-md) calc(-1em - var(--so-space-md));
		text-align: end;
		line-height: 1lh;
		color: var(--hero-mark);
		font-family: var(--so-font-body);
		font-size: 0.8em;
	}
	:where(.hero__route:dir(rtl)) :global(a.hero__route-link::before) {
		content: '\2190';
		content: '\2190' / '';
	}
	:where(.hero__route) :global(.hero__route-link:where(:focus-visible)) {
		outline: none;
	}
	.hero__route:where(:has(:global(:focus-visible))) {
		outline: 2px solid var(--so-surface-ink, var(--so-color-focus));
		outline-offset: var(--so-space-2xs);
		border-radius: var(--so-radius-sm);
	}
	@media (hover: hover) {
		:where(.hero__route) :global(a.hero__route-link:where(:hover)) {
			text-decoration: none;
		}
		/* Under the words alone, never the arrow at the row's end. */
		:where(.hero__route:hover) :global(a.hero__route-link > span) {
			text-decoration-line: underline;
			text-decoration-thickness: 1px;
			text-underline-offset: 0.18em;
		}
	}
	.hero__route-text {
		margin-block-start: var(--so-space-2xs);
		font-family: var(--so-text-small-family);
		font-size: var(--so-text-small-size);
		line-height: var(--so-text-small-line-height);
	}

	/* The statement: the heading across the page's own ground, above the photograph. */
	.hero__statement {
		--hero-mark: var(--so-color-brand);
		width: 100%;
		max-width: calc(var(--so-container-content) + 2 * var(--so-container-gutter));
		margin-inline: auto;
		padding: var(--so-space-2xl) var(--so-container-gutter) var(--so-space-xl);
	}
	.hero__heading:where(.hero__statement .hero__heading) {
		max-width: 20em;
		margin-block-start: var(--so-space-sm);
		color: var(--so-color-brand);
		font-size: calc(var(--so-text-display-size) * 1.16);
	}

	.hero__actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--so-space-md) var(--so-space-xl);
		margin-block-start: var(--so-space-xl);
	}

	/* Phones: the plaque stands forward of the photograph's foot, on the linen under it. */
	@media (max-width: 767.98px) {
		.hero__container {
			padding-inline: var(--so-space-sm);
		}
		.hero__panel:where(.hero--photo .hero__panel) {
			margin-block-start: calc(-1 * var(--so-space-xl));
		}
		.hero__container:where(.hero:not(.hero--photo, .hero--stance-statement) .hero__container) {
			padding-inline: 0;
		}
		/* With no photograph the panel is the whole opening: the section's own air above and below, and no engraved line. */
		.hero__panel:where(.hero:not(.hero--photo, .hero--stance-statement, .hero--stance-doors, .hero--stance-laid) .hero__panel) {
			padding: var(--so-space-3xl) var(--so-container-gutter);
			outline: 0;
		}
		.hero__actions {
			align-self: stretch;
			flex-direction: column;
			align-items: flex-start;
		}
		:where(.hero__actions) :global(.so-btn--primary) {
			width: 100%;
		}
	}

	@media (max-width: 479.98px) {
		/* A shallower band on the narrowest phones, so the first action is on the first screen. */
		.hero__figure:where(.hero:not(.hero--stance-statement) .hero__figure) {
			aspect-ratio: 16 / 9;
		}
		/* Standing, the panel covers the picture's foot: a little more height shows what the people are doing. */
		.hero__figure:where(.hero--photo.hero--stance-standing .hero__figure) {
			aspect-ratio: 3 / 2;
		}
		.hero__statement {
			padding-block: var(--so-space-xl) var(--so-space-lg);
		}
		.hero__heading:where(.hero__statement .hero__heading) {
			font-size: calc(var(--so-text-display-size) * 1.08);
		}
		.hero__figure:where(.hero--stance-statement .hero__figure) {
			aspect-ratio: 5 / 3;
		}
	}

	/* Tablet up: the photograph fills the stage and the plaque stands on its foot, a share of twelve columns wide. */
	/* On a phone the framed column keeps the same clear margin between its line and its words. */
	@media (max-width: 767.98px) {
		.hero__panel:where(.hero--photo.hero--stance-column .hero__panel) {
			padding: calc(var(--so-space-lg) + var(--so-space-xs)) calc(var(--so-space-lg) + var(--so-space-2xs));
		}
	}
	@media (min-width: 768px) {
		.hero__container {
			display: grid;
			grid-template-columns: repeat(12, minmax(0, 1fr));
			column-gap: var(--so-grid-gutter);
		}
		.hero__panel {
			grid-column: 1 / span 7;
			align-self: end;
		}
		:where(.hero--layout-plaque-end:not(.hero--stance-band)) .hero__panel {
			grid-column: 6 / -1;
		}
		/* The stage ends on a laptop's first screen under the theme's header, and grows with a taller one; a long heading
		   makes it taller still, never tighter. */
		.hero__stage:where(.hero--photo .hero__stage) {
			min-height: clamp(42.75rem, 100svh - 13.5rem, 54rem);
			padding-block-start: var(--so-space-2xl);
		}
		.hero__figure {
			position: absolute;
			inset: 0;
			z-index: 0;
			aspect-ratio: auto;
		}
		/* The column: the photograph's whole height, the words in the middle of it. */
		.hero__stage:where(.hero--photo.hero--stance-column .hero__stage) {
			padding-block-start: 0;
		}
		.hero__panel:where(.hero--stance-column .hero__panel) {
			align-self: stretch;
		}
		/* The column's ground runs out to the page's edge on its own side, so no strip of the picture is left beyond it. */
		.hero__stage:where(.hero--stance-column .hero__stage) {
			overflow: clip;
		}
		.hero__panel:where(.hero--photo.hero--stance-column .hero__panel) {
			position: relative;
		}
		.hero__panel:where(.hero--photo.hero--stance-column .hero__panel)::before {
			content: '';
			position: absolute;
			z-index: -1;
			inset-block: 0;
			inset-inline-end: 100%;
			width: 100vw;
			background-color: var(--hero-ground);
		}
		.hero__panel:where(.hero--photo.hero--stance-column.hero--layout-plaque-end .hero__panel)::before {
			inset-inline: 100% auto;
		}
		.hero__panel:where(.hero--stance-column .hero__panel) {
			justify-content: center;
		}
		.hero__top:where(.hero--stance-column .hero__top) {
			margin-block-end: var(--so-space-2xl);
		}
		/* The engraved line is drawn as a frame of its own, level with the page's edge, well inside the column's head and
		   foot and clear of the picture, with room between it and the words. */
		.hero__panel:where(.hero--photo.hero--stance-column .hero__panel) {
			outline: 0;
			padding-block: calc(var(--so-space-xl) + var(--so-space-2xl));
			padding-inline: var(--so-space-xl) calc(var(--so-space-xl) + var(--so-space-lg));
		}
		.hero__panel:where(.hero--photo.hero--stance-column.hero--layout-plaque-end .hero__panel) {
			padding-inline: calc(var(--so-space-xl) + var(--so-space-lg)) var(--so-space-xl);
		}
		.hero__panel:where(.hero--photo.hero--stance-column .hero__panel)::after {
			content: '';
			position: absolute;
			inset-block: var(--so-space-xl);
			inset-inline: 0 var(--so-space-lg);
			outline: var(--so-border-plaque, 0 solid transparent);
			outline-offset: -1px;
			pointer-events: none;
		}
		.hero__panel:where(.hero--photo.hero--stance-column.hero--layout-plaque-end .hero__panel)::after {
			inset-inline: var(--so-space-lg) 0;
		}
		/* The band: a low plaque along the whole foot, the picture clear above it. */
		.hero__panel:where(.hero--stance-band .hero__panel) {
			display: grid;
			grid-column: 1 / -1;
			grid-template-columns: minmax(0, 7fr) minmax(0, 5fr);
			grid-template-rows: auto auto 1fr;
			column-gap: var(--so-grid-gutter);
			align-items: start;
		}
		:where(.hero--stance-band) .hero__top {
			grid-column: 1 / -1;
		}
		:where(.hero--stance-band) .hero__heading {
			grid-column: 1;
			grid-row: 2 / span 3;
		}
		:where(.hero--stance-band) :is(.hero__lead, .hero__routes, .hero__actions) {
			grid-column: 2;
		}
		.hero__lead:where(.hero--stance-band .hero__lead),
		.hero__routes:where(.hero--stance-band .hero__routes:first-of-type) {
			margin-block-start: 0.35em;
		}
		.hero__actions:where(.hero--stance-band .hero__actions) {
			margin-block-start: var(--so-space-lg);
		}
		/* Its photograph is a field of its own, seen whole above the plaque, which stands across the picture's foot with
		   the rest of it on the page. */
		.hero__stage:where(.hero--photo.hero--stance-band .hero__stage) {
			min-height: 0;
			padding-block-start: 0;
		}
		.hero__figure:where(.hero--stance-band .hero__figure) {
			position: relative;
			inset: auto;
			height: clamp(27.5rem, 100svh - 28.75rem, 38rem);
		}
		.hero__panel:where(.hero--photo.hero--stance-band .hero__panel) {
			margin-block-start: calc(-1 * var(--so-space-3xl));
		}
		:where(.hero--photo.hero--stance-band .hero__figure) :global(.hero__media) {
			object-position: 50% 66%;
		}
		/* Under a statement the stage is a panorama, and the plaque a narrower one. */
		.hero__statement {
			padding-block: var(--so-space-3xl) var(--so-space-2xl);
		}
		.hero__stage:where(.hero--photo.hero--stance-statement .hero__stage) {
			min-height: 26rem;
			padding-block-start: var(--so-space-2xl);
		}
		.hero:where(.hero--photo.hero--stance-statement) {
			grid-template-rows: auto minmax(0, 1fr);
			align-content: stretch;
			min-height: clamp(42.75rem, 100svh - 13.5rem, 54rem);
		}
		.hero__heading:where(.hero__statement .hero__heading) {
			font-size: calc(var(--so-text-display-size) * 1.36);
		}
		/* A panorama keeps the upper part of its picture, where the faces are. */
		:where(.hero--stance-statement .hero__figure) :global(.hero__media) {
			object-position: 15% 18%;
		}
		/* With no photograph the plaque is the section: its words start on the page's edge, with the usual air. */
		.hero:where(:not(.hero--photo, .hero--stance-statement)) {
			padding-block: var(--so-space-section);
		}
		.hero__panel:where(.hero:not(.hero--photo, .hero--stance-statement) .hero__panel) {
			padding: 0;
			outline: 0;
		}
	}
	/* A tablet is too narrow to stand a plaque beside a panorama's faces: the picture keeps a band of its own, and the
	   plaque overlaps its foot. */
	@media (min-width: 768px) and (max-width: 1023.98px) {
		/* Half the page's width is a narrow column for display type: a little smaller, so a line holds its words. */
		.hero__heading:where(.hero--stance-standing .hero__heading, .hero--stance-column .hero__heading) {
			font-size: calc(var(--so-text-display-size) * 0.87);
			line-height: 1.04;
		}
		/* Beside a tall column the picture keeps half the page, clear of the faces in it. */
		.hero__panel:where(.hero--photo.hero--stance-column .hero__panel) {
			--so-space-plaque: var(--so-space-lg);
			grid-column: 1 / span 6;
		}
		.hero__panel:where(.hero--photo.hero--stance-column.hero--layout-plaque-end .hero__panel) {
			grid-column: 7 / -1;
		}
		.hero__stage:where(.hero--photo.hero--stance-column .hero__stage) {
			min-height: 35rem;
		}
		.hero:where(.hero--photo.hero--stance-statement) {
			grid-template-rows: none;
			min-height: 0;
		}
		.hero__stage:where(.hero--photo.hero--stance-statement .hero__stage) {
			min-height: 0;
			padding-block-start: 0;
		}
		.hero__figure:where(.hero--stance-statement .hero__figure) {
			position: relative;
			aspect-ratio: 2 / 1;
		}
		.hero__panel:where(.hero--photo.hero--stance-statement .hero__panel) {
			grid-column: 4 / -1;
			margin-block-start: calc(-1 * var(--so-space-2xl));
		}
	}
	@media (min-width: 1024px) {
		.hero__panel {
			grid-column: 1 / calc(var(--hero-split) + 1);
		}
		.hero__panel:where(.hero--stance-band .hero__panel) {
			grid-column: 1 / -1;
			column-gap: calc(1.5 * var(--so-grid-gutter));
		}
		/* A low plaque has the width for larger words, and its photograph asks for them. */
		.hero__heading:where(.hero--stance-band .hero__heading) {
			font-size: calc(var(--so-text-display-size) * 1.14);
		}
		:where(.hero--layout-plaque-end:not(.hero--stance-band)) .hero__panel {
			grid-column: calc(13 - var(--hero-split)) / -1;
		}
	}

	/* Full-height column. The photograph starts at the plaque edge and bleeds to the other edge of
	   the viewport. A narrow portrait keeps its face in the open column even as the plaque is resized. */
	:where(.hero--stance-column .hero__figure) :global(.hero__media) {
		object-position: 50% 42%;
	}
	:where(.hero__figure) :global(.hero__media--portrait) {
		object-position: 50% 27%;
	}
	@media (max-width: 767.98px) {
		.hero__figure:where(.hero__container > .hero__figure) {
			margin-inline: calc(-1 * var(--so-space-sm));
		}
		.hero__panel:where(.hero__figure + .hero__panel) {
			position: relative;
		}
	}
	@media (min-width: 768px) {
		.hero__container:where(.hero--stance-column .hero__container) {
			container-type: inline-size;
		}
		.hero__figure:where(.hero__container > .hero__figure) {
			--hero-bleed: calc((100cqi - 100vw) / 2);
			grid-column: calc(var(--hero-split) + 1) / -1;
			inset-inline: calc(-1 * var(--so-grid-gutter)) var(--hero-bleed);
		}
		.hero__figure:where(.hero--layout-plaque-end .hero__container > .hero__figure) {
			grid-column: 1 / calc(13 - var(--hero-split));
			inset-inline: var(--hero-bleed) calc(-1 * var(--so-grid-gutter));
		}
	}
	@media (min-width: 768px) and (max-width: 1023.98px) {
		.hero__figure:where(.hero__container > .hero__figure) {
			grid-column: 7 / -1;
		}
		.hero__figure:where(.hero--layout-plaque-end .hero__container > .hero__figure) {
			grid-column: 1 / 7;
		}
	}

	/* Nothing stands beside the words now, so they start at the page's edge whichever side the plaque was on, and any
	   routes take the other half. */
	@media (min-width: 768px) {
		.hero__panel:where(.hero:not(.hero--photo, .hero--stance-statement, .hero--stance-doors, .hero--stance-laid) .hero__panel) {
			grid-column: 1 / span 7;
		}
		.hero__panel:where(.hero:not(.hero--photo, .hero--stance-statement, .hero--stance-doors, .hero--stance-laid) .hero__panel:has(.hero__routes)) {
			grid-column: 1 / -1;
			display: grid;
			grid-template-columns: repeat(2, minmax(0, 1fr));
			column-gap: calc(2 * var(--so-grid-gutter));
			/* The last row takes what the routes need beyond the words, so the words keep their own spacing. */
			grid-template-rows: repeat(4, auto) 1fr;
		}
		.hero__routes:where(.hero:not(.hero--photo, .hero--stance-statement, .hero--stance-doors, .hero--stance-laid) .hero__routes) {
			grid-column: 2;
			grid-row: 1 / span 5;
			align-self: start;
			justify-self: stretch;
			margin-block-start: 0;
		}
	}

	/* Doors: the theme's deep ground, the heading across it, and each route a panel of its own: the choice is the page. */
	.hero:where(.hero--stance-doors) {
		padding-block: 0 var(--so-space-2xl);
		background-color: var(--so-color-inverse);
		color: var(--so-color-on-inverse);
	}
	:where(.hero--stance-doors) .hero__statement {
		--hero-mark: var(--so-color-accent);
		padding-block: var(--so-space-xl) var(--so-space-lg);
	}
	.hero__heading:where(.hero--stance-doors .hero__statement .hero__heading) {
		color: inherit;
	}
	.hero__doors {
		min-width: 0;
	}
	.hero__panel:where(.hero--stance-doors .hero__panel) {
		margin-block-start: 0;
		padding: 0;
		outline: 0;
		background: none;
		color: inherit;
	}
	.hero__container:where(.hero--stance-doors .hero__container) {
		padding-inline: var(--so-container-gutter);
	}
	.hero__routes:where(.hero--stance-doors .hero__routes) {
		display: grid;
		gap: var(--so-space-sm);
		margin-block-start: 0;
		border-block-start: 0;
	}
	.hero__routes:where(.hero--stance-doors .hero__lead + .hero__routes) {
		margin-block-start: var(--so-space-lg);
	}
	.hero__route:where(.hero--stance-doors .hero__route) {
		--so-surface-ink: var(--so-color-text);
		--so-surface-ink-secondary: initial;
		--so-surface-ink-secondary-edge: initial;
		--hero-mark: var(--so-color-brand);
		display: flex;
		flex-direction: column;
		padding: var(--so-space-lg);
		border-block-end: 0;
		background-color: var(--so-color-background);
		color: var(--so-color-text);
	}
	.hero__route:where(.hero--stance-doors .hero__route:nth-child(even)) {
		background-color: var(--so-color-surface-alt);
	}
	:where(.hero--stance-doors .hero__route) :global(.hero__route-link) {
		font-family: var(--so-text-h2-family);
		font-size: var(--so-text-h2-size);
		font-weight: var(--so-text-display-weight);
		line-height: var(--so-text-h2-line-height);
		letter-spacing: var(--so-text-h2-tracking);
		text-wrap: balance;
	}
	/* The ring stands inside the door, on the door's own ground: outside it the deep hero would swallow it. */
	.hero__route:where(.hero--stance-doors .hero__route:has(:global(:focus-visible))) {
		outline: 3px solid var(--so-color-text);
		outline-offset: calc(-1 * var(--so-space-xs));
	}
	.hero__route-text:where(.hero--stance-doors .hero__route-text) {
		margin-block-start: var(--so-space-sm);
		font-size: var(--so-text-body-size);
		line-height: var(--so-text-body-line-height);
	}
	.hero__figure:where(.hero--stance-doors .hero__figure) {
		order: 1;
		margin: var(--so-space-sm) var(--so-container-gutter) 0;
	}
	@media (hover: hover) {
		.hero__route:where(.hero--stance-doors .hero__route:hover:has(:global(a))) {
			background-color: var(--so-color-surface);
		}
	}
	@media (min-width: 768px) {
		.hero:where(.hero--stance-doors) {
			padding-block-end: var(--so-space-3xl);
		}
		:where(.hero--stance-doors) .hero__statement {
			padding-block: var(--so-space-2xl) var(--so-space-xl);
		}
		.hero__stage:where(.hero--stance-doors .hero__stage) {
			min-height: 0;
			padding-block-start: 0;
		}
		.hero__panel:where(.hero--stance-doors .hero__panel) {
			grid-column: 1 / -1;
			align-self: stretch;
		}
		/* Five doors need more than a fifth of a tablet apiece. The last row shares its space too. */
		.hero__routes:where(.hero--stance-doors .hero__routes) {
			display: flex;
			flex-wrap: wrap;
			column-gap: var(--so-grid-gutter);
		}
		.hero__route:where(.hero--stance-doors .hero__route) {
			flex: 1 1 max(18rem, 30%);
			min-width: 0;
			min-height: clamp(16rem, 37svh, 21rem);
			padding: var(--so-space-xl);
		}
		.hero__route-text:where(.hero--stance-doors .hero__route-text) {
			margin-block-start: auto;
			padding-block-start: var(--so-space-md);
			border-block-start: 1px solid currentColor;
		}
		.hero__figure:where(.hero--stance-doors .hero__figure) {
			position: relative;
			inset: auto;
			aspect-ratio: 5 / 2;
			margin-block-start: var(--so-grid-gutter);
		}
	}
	@media (min-width: 1024px) {
		.hero__stage:where(.hero--photo.hero--stance-doors .hero__stage) {
			grid-template-columns: minmax(0, 1fr) calc((100% - var(--so-grid-gutter)) * var(--hero-doors) / 12);
			column-gap: var(--so-grid-gutter);
			width: 100%;
			max-width: calc(var(--so-container-content) + 2 * var(--so-container-gutter));
			margin-inline: auto;
			padding-inline: var(--so-container-gutter);
		}
		.hero__container:where(.hero--photo.hero--stance-doors .hero__container) {
			display: block;
			padding-inline: 0;
		}
		.hero__figure:where(.hero--stance-doors .hero__figure) {
			margin: 0;
			height: 100%;
			aspect-ratio: auto;
		}
		:where(.hero--stance-doors .hero__figure) :global(.hero__media) {
			object-position: 50% 30%;
		}
		/* Beside the photograph the doors stand one over the other, each read in one sweep to its arrow. */
		.hero__routes:where(.hero--photo.hero--stance-doors .hero__routes) {
			display: grid;
			gap: var(--so-space-md);
		}
		.hero__route:where(.hero--photo.hero--stance-doors .hero__route) {
			justify-content: center;
			min-height: clamp(9.5rem, 20svh, 11.5rem);
			padding: var(--so-space-lg) var(--so-space-xl);
		}
		.hero__route-text:where(.hero--photo.hero--stance-doors .hero__route-text) {
			margin-block-start: var(--so-space-xs);
			padding-block-start: 0;
			border-block-start: 0;
		}
	}
	/* On a phone both doors and the head of the picture stand near the first screen. */
	@media (max-width: 767.98px) {
		.hero__route:where(.hero--stance-doors .hero__route) {
			padding: calc(var(--so-space-md) + var(--so-space-2xs)) var(--so-space-lg);
		}
		:where(.hero--stance-doors .hero__route) :global(.hero__route-link) {
			font-size: calc(var(--so-text-h3-size) * 1.25);
		}
		.hero__route-text:where(.hero--stance-doors .hero__route-text) {
			margin-block-start: var(--so-space-xs);
		}
	}
	/* Side by side on a tablet, the doors' words are set to the door, never broken in one. */
	@media (min-width: 768px) and (max-width: 1023.98px) {
		.hero__route:where(.hero--stance-doors .hero__route) {
			justify-content: center;
			min-height: clamp(10rem, 20svh, 13rem);
			padding: var(--so-space-lg);
		}
		.hero__route-text:where(.hero--stance-doors .hero__route-text) {
			margin-block-start: var(--so-space-sm);
			padding-block-start: 0;
			border-block-start: 0;
		}
		:where(.hero--stance-doors .hero__route) :global(.hero__route-link) {
			font-size: calc(var(--so-text-h3-size) * 1.15);
			overflow-wrap: normal;
		}
	}
	/* Standing on a photograph, the heading stays a size the panel can carry, with the action still on the first screen. */
	@media (min-width: 1024px) {
		.hero__heading:where(.hero--photo:is(.hero--stance-standing, .hero--stance-column) .hero__panel .hero__heading) {
			/* design-lint-allow literal-font-size: the style's own size, held to what a panel of five or seven columns can carry */
			font-size: min(var(--so-text-display-size), 4.25rem);
		}
	}
	/* Pale on a photograph, the plaque wears a deep head that carries its eyebrow, so its shape holds against a bright
	   picture and at the size of a card. */
	.hero__top:where(.hero--photo.hero--tone-default.hero--stance-standing .hero__top) {
		--hero-mark: var(--so-color-accent);
		margin: calc(-1 * var(--so-space-plaque, var(--so-space-2xl))) calc(-1 * var(--so-space-plaque, var(--so-space-2xl))) var(--so-space-lg);
		padding: var(--so-space-md) var(--so-space-plaque, var(--so-space-2xl));
		border-block-end: 0;
		background-color: var(--so-color-inverse);
		color: var(--so-color-on-inverse);
	}

	/* Laid: the heading, the photograph from edge to edge, and the routes sharing its foot, each half the page. */
	.hero:where(.hero--stance-laid) {
		padding-block: 0;
		background-color: var(--so-color-inverse);
		color: var(--so-color-on-inverse);
	}
	:where(.hero--stance-laid) .hero__statement {
		--hero-mark: var(--so-color-accent);
		padding-block: var(--so-space-lg);
	}
	/* What the firm does, in the heading's own face and large enough to read beside it, however small the page is shown. */
	.hero__eyebrow:where(.hero--stance-laid .hero__statement .hero__eyebrow) {
		font-family: var(--so-text-display-family);
		font-size: calc(var(--so-text-display-size) * 0.58);
		font-weight: var(--so-text-display-weight);
		line-height: 1.1;
		letter-spacing: var(--so-text-display-tracking);
		text-transform: none;
	}
	.hero__heading:where(.hero--stance-laid .hero__statement .hero__heading) {
		max-width: none;
		color: inherit;
		font-size: calc(var(--so-text-display-size) * 1.14);
		line-height: 1;
	}
	.hero__stage:where(.hero--stance-laid .hero__stage) {
		/* Where the page's content begins, so the outer words stand under the heading on a screen wider than it. */
		--hero-edge: max(var(--so-container-gutter), calc(50vw - var(--so-container-content) / 2));
		display: block;
		min-height: 0;
		padding-block: 0;
	}
	.hero__figure:where(.hero--stance-laid .hero__figure) {
		position: relative;
		inset: auto;
		width: 100%;
		aspect-ratio: calc(var(--hero-laid-shape) * 0.385);
		margin: 0;
	}
	:where(.hero--stance-laid .hero__figure) :global(.hero__media) {
		object-position: 100% 49%;
	}
	.hero__container:where(.hero--stance-laid .hero__container) {
		display: block;
		max-width: none;
		padding: 0;
	}
	.hero__panel:where(.hero--stance-laid .hero__panel) {
		width: 100%;
		margin: 0;
		padding: 0;
		outline: 0;
		background: none;
		color: inherit;
	}
	.hero__lead:where(.hero--stance-laid .hero__lead) {
		margin-inline: var(--hero-edge);
		padding-block: var(--so-space-lg);
	}
	.hero__actions:where(.hero--stance-laid .hero__actions) {
		margin: 0;
		padding: var(--so-space-lg) var(--hero-edge);
	}
	.hero__routes:where(.hero--stance-laid .hero__routes) {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		row-gap: 0;
		width: 100%;
		margin: 0;
		border-block-start: 0;
	}
	.hero__route:where(.hero--stance-laid .hero__route) {
		--so-surface-ink: var(--so-color-text);
		--so-surface-ink-secondary: initial;
		--so-surface-ink-secondary-edge: initial;
		--hero-mark: var(--so-color-brand);
		display: flex;
		flex-direction: column;
		justify-content: center;
		padding: calc(var(--so-space-md) + var(--so-space-2xs)) var(--so-container-gutter);
		border-block-end: 0;
		background-color: var(--so-color-background);
		color: var(--so-color-text);
	}
	.hero__route:where(.hero--stance-laid .hero__route:nth-child(even)) {
		background-color: color-mix(in srgb, var(--so-color-surface-alt) 92%, var(--so-color-text));
	}
	:where(.hero--stance-laid .hero__route) :global(.hero__route-link) {
		font-family: var(--so-text-h2-family);
		font-size: calc(var(--so-text-h3-size) * 1.25);
		font-weight: var(--so-text-display-weight);
		line-height: var(--so-text-h2-line-height);
		letter-spacing: var(--so-text-h2-tracking);
		text-wrap: balance;
	}
	.hero__route:where(.hero--stance-laid .hero__route:has(:global(:focus-visible))) {
		outline: 3px solid var(--so-color-text);
		outline-offset: calc(-1 * var(--so-space-xs));
	}
	.hero__route-text:where(.hero--stance-laid .hero__route-text) {
		margin-block-start: var(--so-space-2xs);
		font-size: var(--so-text-body-size);
		line-height: var(--so-text-body-line-height);
	}
	@media (hover: hover) {
		.hero__route:where(.hero--stance-laid .hero__route:hover:has(:global(a))) {
			background-color: var(--so-color-surface);
		}
	}
	@media (min-width: 768px) {
		.hero__heading:where(.hero--stance-laid .hero__statement .hero__heading) {
			font-size: calc(var(--so-text-display-size) * 1.5);
		}
		.hero__figure:where(.hero--stance-laid .hero__figure) {
			aspect-ratio: var(--hero-laid-shape);
			max-height: 70svh;
			min-height: 14rem;
		}
		.hero__routes:where(.hero--stance-laid .hero__routes) {
			display: flex;
			flex-wrap: wrap;
		}
		.hero__route:where(.hero--stance-laid .hero__route) {
			flex: 1 1 max(19rem, 30%);
			min-width: 0;
			padding-block: var(--so-space-lg);
		}
		.hero__route:where(.hero__routes:has(> :nth-child(4):last-child) .hero__route) {
			flex-basis: 40%;
		}
		/* Two routes are wide enough to give way to the content's edges; three or more keep their own. */
		.hero__route:where(.hero--stance-laid .hero__route:first-child:nth-last-child(-n + 2)) {
			padding-inline-start: var(--hero-edge);
		}
		.hero__route:where(.hero--stance-laid .hero__route:last-child:nth-child(-n + 2)) {
			padding-inline-end: var(--hero-edge);
		}
	}
	@media (min-width: 1024px) {
		.hero__heading:where(.hero--stance-laid .hero__statement .hero__heading) {
			font-size: calc(var(--so-text-display-size) * 1.64);
		}
		/* With a line over the heading, its first line sits nearer the top, and the routes stay on the first screen. */
		:where(.hero--stance-laid) .hero__statement:where(:has(> .hero__eyebrow)) {
			padding-block-start: var(--so-space-sm);
		}
		.hero__heading:where(.hero--stance-laid .hero__eyebrow + .hero__heading) {
			margin-block-start: var(--so-space-2xs);
		}
		.hero__figure:where(.hero--stance-laid:has(.hero__statement > .hero__eyebrow) .hero__figure) {
			max-height: calc(100svh - 27.5rem);
		}
		:where(.hero--stance-laid .hero__route) :global(.hero__route-link) {
			font-size: var(--so-text-h2-size);
		}
	}
</style>
