<script>
	/**
	 * Broadsheet's split front page, from desktop two equal columns (REVIEW.md D27): the kicker, headline, italic
	 * standfirst and actions as one group (the Copy part), centred on the height of a large square picture beside them.
	 * The owner drags the split between the two on the canvas (the container's copyShare, in twelfths of the site grid).
	 * "Image first" puts the picture in the opening columns instead, by grid placement, so the picture always follows the
	 * copy in reading order. A wide illustration takes a row of its own under the copy. A published hero with no picture closes to one column of copy, its headline across the page at the
	 * display size; the editor keeps the empty slot so a picture can be added.
	 */
	import { has } from '../runtime/util.js';
	import SoImage from '../runtime/Image.svelte';
	import SoLink from '../runtime/Link.svelte';

	let {
		eyebrow = '',
		heading = 'What the river keeps: a year on the lower Wye with the people who mend its banks',
		headingLevel = 'h1',
		headingEntrance = 'none',
		lead = 'Ruth Ainsley spent four seasons with the volunteers who rebuild the banks by hand, and found a town rebuilding itself.',
		primaryLabel = '',
		primaryLink = null,
		secondaryLabel = '',
		secondaryLink = null,
		image = { src: null, alt: '' },
		fit,
		caption = '',
		printed = false,
		variant_tone = 'default',
		variant_layout = 'default',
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

	// Show a wide plate at its original ratio. The two-column front keeps its square crop.
	const pictureFit = $derived(fit ?? (variant_layout === 'wide' ? 'original' : 'crop'));
	const hasCopy = $derived(has(heading) || has(eyebrow) || has(lead) || (has(primaryLabel) && has(primaryLink)) || (has(secondaryLabel) && has(secondaryLink)));
</script>

<section
	class={[
		'hero',
		'so-section',
		`hero--tone-${variant_tone}`,
		`hero--layout-${variant_layout}`,
		`hero--fit-${pictureFit}`,
		so_editing && 'hero--editing',
		!so_editing && !hasCopy && 'hero--picture-only',
		so_o?.root,
		className
	]}
	id={so_id} data-appear={so_appear} data-appear-stagger={so_stagger}
>
	<div class={['hero__container', so_o?.container]}>
		<div class={['hero__content', so_o?.content]}>
			{#if has(eyebrow)}<p data-so-text={so_text?.('eyebrow')} class={['hero__eyebrow', so_o?.eyebrow]}>{eyebrow}</p>{/if}
			{#if has(heading)}
				<svelte:element
					this={headingLevel}
					data-so-text={so_text?.('heading')}
					data-appear={headingEntrance === 'words' ? 'words' : undefined}
					class={['hero__heading', so_o?.heading]}
				>{heading}</svelte:element>
			{/if}
			{#if has(lead)}<p data-so-text={so_text?.('lead')} class={['hero__lead', so_o?.lead]}>{lead}</p>{/if}
			{#if has(primaryLabel) || has(secondaryLabel)}
				<div class={['hero__actions', so_o?.actions]}>
					{#if has(primaryLabel)}
						<SoLink data-so-text={so_text?.('primaryLabel')} link={primaryLink} appearance="primary" class={['hero__action', so_o?.action]}>{primaryLabel}</SoLink>
					{/if}
					{#if has(secondaryLabel)}
						<SoLink data-so-text={so_text?.('secondaryLabel')} link={secondaryLink} appearance="secondary" class={['hero__action', so_o?.secondaryAction]}>{secondaryLabel}</SoLink>
					{/if}
				</div>
			{/if}
		</div>
		<figure class={['hero__figure', so_o?.figure]}>
			<div class={['hero__plate', printed && has(image) && 'hero__print']}>
				<SoImage
					{image}
					eager={so_eager}
					sizes={variant_layout === 'wide' || !hasCopy ? '100vw' : '(min-width: 1024px) 50vw, 100vw'}
					frame={so_px?.media}
					class={['hero__media', so_o?.media]}
				/>
			</div>
			{#if has(caption)}<figcaption data-so-text={so_text?.('caption')} class={['hero__caption', so_o?.caption]}>{caption}</figcaption>{/if}
		</figure>
	</div>
</section>

<style>
	/* The page's lead, with a section's room above and below: the next section follows at the ordinary section gap, so
	   the page has one section gap (REVIEW.md D1, D11). */
	/* A taller minimum height (the Section's handle) centres the opening in it. */
	.hero {
		container: split-front / inline-size;
		align-content: center;
		padding-block: var(--so-space-section);
		padding-inline: var(--so-container-gutter);
		background-color: var(--so-color-background);
		color: var(--so-color-text);
	}
	.hero:where(.hero--tone-muted) {
		background-color: var(--so-color-surface-alt);
	}
	.hero:where(.hero--tone-inverse) {
		background-color: var(--so-color-inverse);
		color: var(--so-color-on-inverse);
	}

	/* One column on a phone and tablet, in source order: the copy, then the picture. The split is how many of twelve
	 * columns the copy takes beside the picture from desktop up: equal halves unless the owner drags it. */
	.hero__container {
		container: front-columns / inline-size;
		--hero-split: 6;
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		grid-template-areas: 'content' 'media';
		align-content: start;
		width: 100%;
		max-width: var(--so-container-content);
		margin-inline: auto;
	}

	/* The Copy part: kicker, headline, standfirst and actions, one column whose items keep margins of their own. */
	.hero__content {
		grid-area: content;
		display: flex;
		flex-direction: column;
		min-width: 0;
	}

	/* The opening's parts open up going down (REVIEW.md D19): the kicker `space.lg` over the headline, the headline
	 * `space.md` over the standfirst, the standfirst `space.xl` over its actions. */
	.hero__eyebrow {
		margin-block-end: var(--so-space-lg);
		font-family: var(--so-text-eyebrow-family);
		font-size: var(--so-text-eyebrow-size);
		line-height: var(--so-text-eyebrow-line-height);
		font-weight: var(--so-text-eyebrow-weight);
		letter-spacing: var(--so-text-eyebrow-tracking);
		text-transform: var(--so-text-eyebrow-transform, none);
		color: var(--so-color-brand);
	}
	:where(.hero--tone-inverse) .hero__eyebrow {
		color: var(--so-color-accent);
	}

	.hero__heading {
		max-width: 20em;
		font-family: var(--so-text-display-family);
		font-size: var(--so-text-display-size);
		line-height: var(--so-text-display-line-height);
		font-weight: var(--so-text-display-weight);
		letter-spacing: var(--so-text-display-tracking);
		text-transform: var(--so-text-display-transform, none);
		text-wrap: balance;
	}

	/* The standfirst takes the reading measure whole, within its column (REVIEW.md D4), in the ground's own ink (D8). */
	.hero__lead {
		max-width: var(--so-container-reading);
		margin-block-start: var(--so-space-md);
		font-family: var(--so-text-lead-family);
		font-size: var(--so-text-lead-size);
		line-height: var(--so-text-lead-line-height);
		font-weight: var(--so-text-lead-weight);
		letter-spacing: var(--so-text-lead-tracking);
		text-transform: var(--so-text-lead-transform, none);
		font-style: italic;
		text-wrap: pretty;
	}

	.hero__actions {
		display: flex;
		flex-direction: column;
		align-items: stretch;
		gap: var(--so-space-sm);
		margin-block-start: var(--so-space-xl);
	}
	:where(.hero__actions) :global(.hero__action) {
		width: 100%;
	}

	/* The picture's side of the split: the box the copy's share leaves, which the picture fills. */
	.hero__figure {
		grid-area: media;
		min-width: 0;
		margin: var(--so-space-2xl) 0 0;
	}
	/* The picture: 4:5 on a phone, no rounded corners, a faint paper tint showing until it loads. */
	:where(.hero__container) :global(.hero__media) {
		width: 100%;
		aspect-ratio: 4 / 5;
		object-fit: cover;
		border-radius: var(--so-radius-md);
	}
	:where(.hero__container) :global(.hero__media:where(:not(.so-img--placeholder))) {
		display: block;
		background: color-mix(in srgb, currentColor 6%, transparent);
	}

	/* On a phone, and beside the picture from desktop, the headline takes the h1 style, so a long one doesn't run to six
	 * or more lines. */
	@container split-front (width < 34rem) or (width >= 58rem) {
		.hero__heading {
			font-family: var(--so-text-h1-family);
			font-size: var(--so-text-h1-size);
			line-height: var(--so-text-h1-line-height);
			font-weight: var(--so-text-h1-weight);
			letter-spacing: var(--so-text-h1-tracking);
			text-transform: var(--so-text-h1-transform, none);
		}
	}

	@container split-front (min-width: 34rem) {
		.hero__actions {
			flex-direction: row;
			flex-wrap: wrap;
			align-items: center;
		}
		:where(.hero__actions) :global(.hero__action) {
			width: auto;
		}
		/* On a tablet the picture turns landscape, 3:2, under the copy. */
		:where(.hero__container) :global(.hero__media) {
			aspect-ratio: 3 / 2;
		}
	}

	/* From desktop: the copy and the picture side by side across whole columns of the site grid, each centred on the
	 * taller one's height (REVIEW.md D27). The copy's share of twelve is scaled to the site's column count and rounded
	 * once, so both edges meet the grid's lines; six by default, two equal halves. "Image first" gives the copy the same
	 * count of columns, at the end. */
	@container split-front (min-width: 58rem) {
		.hero__container {
			--hero-columns: max(2, var(--so-grid-columns));
			--hero-span: round(max(1, min(var(--hero-columns) - 1, var(--hero-columns) * var(--hero-split) / 12)), 1);
			--hero-line: calc(var(--hero-span) + 1);
			grid-template-columns: repeat(var(--hero-columns), minmax(0, 1fr));
			grid-template-areas: none;
			/* On a dense grid the gutters alone can be wider than the row. */
			column-gap: min(var(--so-grid-gutter), 100% / var(--hero-columns));
		}
		:where(.hero--layout-media-start) .hero__container {
			--hero-line: calc(var(--hero-columns) - var(--hero-span) + 1);
		}
		.hero__content {
			grid-row: 1;
			grid-column: 1 / var(--hero-line);
			align-self: center;
		}
		:where(.hero--layout-media-start) .hero__content {
			grid-column: var(--hero-line) / -1;
		}
		.hero__figure {
			grid-row: 1;
			grid-column: var(--hero-line) / -1;
			align-self: center;
			margin-block-start: 0;
		}
		:where(.hero--layout-media-start) .hero__figure {
			grid-column: 1 / var(--hero-line);
		}
		:where(.hero__container) :global(.hero__media) {
			aspect-ratio: 1;
		}
	}

	:where(.hero--layout-wide, .hero--picture-only) :global(.hero__media) {
		aspect-ratio: 3 / 2;
	}
	/* A wide illustration runs under the opening. A single picture can stand on its own as a plate. */
	@container split-front (min-width: 58rem) {
		.hero__content:where(.hero--layout-wide *) {
			grid-column: 1 / -1;
		}
		.hero__figure:where(.hero--layout-wide *) {
			grid-area: 2 / 1 / auto / -1;
			margin-block-start: var(--so-space-2xl);
		}
		.hero__heading:where(.hero--layout-wide *) {
			font-family: var(--so-text-display-family);
			font-weight: var(--so-text-display-weight);
			text-transform: var(--so-text-display-transform, none);
			font-size: var(--so-text-display-size);
			line-height: var(--so-text-display-line-height);
			letter-spacing: var(--so-text-display-tracking);
		}
		:where(.hero--layout-wide, .hero--picture-only) :global(.hero__media) {
			aspect-ratio: 2 / 1;
		}
	}
	:where(.hero--fit-whole) :global(.hero__media) {
		object-fit: contain;
	}
	:where(.hero--fit-original) :global(.hero__media:where(:not(.so-img--placeholder))) {
		aspect-ratio: auto;
		object-fit: contain;
	}
	.hero__caption {
		margin-block-start: var(--so-space-sm);
		font-family: var(--so-text-small-family);
		font-size: var(--so-text-small-size);
		line-height: var(--so-text-small-line-height);
		font-weight: var(--so-text-small-weight);
		letter-spacing: var(--so-text-small-tracking);
		text-transform: var(--so-text-small-transform, none);
		color: var(--so-color-muted);
		text-wrap: pretty;
	}
	.hero__caption:where(.hero--tone-inverse *) {
		color: color-mix(in srgb, var(--so-color-on-inverse) 80%, var(--so-color-inverse));
	}

	/* Printed: the picture takes the site's own two inks, its darks the dark ground and its lights the ink on it. The
	 * print stands where the picture does, and the picture fills it. */
	.hero__print {
		position: relative;
		isolation: isolate;
		background-color: var(--so-color-on-inverse);
	}
	.hero__print::after {
		content: '';
		position: absolute;
		inset: 0;
		background-color: var(--so-color-inverse);
		mix-blend-mode: screen;
		pointer-events: none;
	}
	:where(.hero__print) :global(.hero__media) {
		background-color: var(--so-color-inverse);
		filter: grayscale(1) contrast(1.5);
		mix-blend-mode: multiply;
	}

	/* Published, or in Preview, with no picture: the empty slot goes and the copy keeps one column, its headline at the
	 * display size from tablet up. */
	.hero__figure:where(.hero:not(.hero--editing) *):where(:has(:global(.so-img--placeholder))) {
		display: none;
	}
	@container split-front (min-width: 58rem) {
		:where(.hero:not(.hero--editing)) .hero__container:where(:has(.hero__plate > :global(.so-img--placeholder))) {
			grid-template-columns: minmax(0, 1fr);
		}
		.hero__content:where(.hero:not(.hero--editing) .hero__container:has(.hero__plate > :global(.so-img--placeholder)) *) {
			grid-column: 1 / -1;
		}
		.hero__heading:where(.hero:not(.hero--editing) .hero__container:has(.hero__plate > :global(.so-img--placeholder)) *) {
			font-family: var(--so-text-display-family);
			font-size: var(--so-text-display-size);
			line-height: var(--so-text-display-line-height);
			font-weight: var(--so-text-display-weight);
			letter-spacing: var(--so-text-display-tracking);
			text-transform: var(--so-text-display-transform, none);
		}
	}

	/* The editor keeps a button with no destination selectable. A live page drops it and its gap. */
	.hero__actions:where(:empty) {
		display: none;
	}
	:where(.hero__content) > .hero__lead:where(:first-child),
	:where(.hero__content) > .hero__actions:where(:first-child) {
		margin-block-start: 0;
	}

	/* The inspector can make the column much narrower than the section on a large screen.
	   Reunite the two sides before a headline or action is forced into a sliver. */
	@container front-columns (width < 46rem) {
		.hero__content {
			grid-area: 1 / 1 / auto / -1;
		}
		.hero__figure {
			grid-area: 2 / 1 / auto / -1;
			margin-block-start: var(--so-space-2xl);
		}
	}
	.hero__content:where(.hero--picture-only *) {
		display: none;
	}
	.hero__figure:where(.hero--picture-only *) {
		grid-area: 1 / 1 / auto / -1;
		margin-block: 0;
	}
	.hero:where(.hero--picture-only):where(:has(:global(.so-img--placeholder))) {
		display: none;
	}
</style>
