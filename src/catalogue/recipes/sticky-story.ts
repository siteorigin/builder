/**
 * The sticky storytelling recipe (#5052): a code component that pins one visual beside narrative panels that scroll
 * past it, written as plain static HTML and CSS with no script and no scroll library, so a page served as plain HTML
 * stays plain. docs/recipes/sticky-storytelling.md says how it works and how to adapt it; the browser test
 * (tests/unit/sticky-story-browser.test.ts) holds it to what it promises.
 *
 * - The visual column is `position: sticky` and the document scrolls as it always does: nothing is virtual, nothing
 *   listens to the wheel, no panel is taken out of flow.
 * - Scroll-driven animations (`animation-timeline: view()`) only dim the panels that are not yet at the middle of the
 *   screen and fill a progress bar. They are written inside `@supports (animation-timeline: view())` and a screen whose
 *   visitor has not asked for reduced motion, and no panel is ever hidden: the dimmest a panel gets is still readable.
 * - Without scroll timelines, JavaScript, with reduced motion and in print, the panels sit in document order at full
 *   strength, the visual is not pinned in print, and nothing is clipped.
 * - The editor's Edit mode (`html[data-so-editing]`) holds the animations still, so a panel is edited at rest.
 */
export const STICKY_STORY_SOURCE = `<script>
	/**
	 * A pinned visual beside panels that scroll past it. The first panel's picture shows pinned; each panel is a
	 * heading and its words, in the order a reader meets them.
	 */
	const uid = $props.id();
	let {
		eyebrow = 'How it works',
		heading = 'From first sketch to finished room',
		image = '',
		imageAlt = '',
		panels = [
			{ title: 'Measure', body: 'We start by walking the space with you, noting the light, the lines and the way you use each corner.' },
			{ title: 'Sketch', body: 'Rough ideas become plans you can read at a glance, with the trade-offs written beside each one.' },
			{ title: 'Build', body: 'A small crew works room by room, so you can keep living in the parts we are not touching.' },
			{ title: 'Hand over', body: 'You get the keys, the drawings and a list of everything that was used, for whoever comes next.' }
		]
	} = $props();
</script>

<section class="sticky-story" aria-labelledby="{uid}-heading">
	<header class="sticky-story__head">
		<p class="sticky-story__eyebrow">{eyebrow}</p>
		<h2 id="{uid}-heading" class="sticky-story__heading">{heading}</h2>
	</header>
	<div class="sticky-story__layout">
		<div class="sticky-story__visual">
			<figure class="sticky-story__figure">
				{#if image}
					<img class="sticky-story__image" src={image} alt={imageAlt} />
				{:else}
					<div class="sticky-story__placeholder" aria-hidden="true"></div>
				{/if}
			</figure>
			<div class="sticky-story__progress" aria-hidden="true"><span class="sticky-story__bar"></span></div>
		</div>
		<ol class="sticky-story__panels" role="list">
			{#each panels as panel, i}
				<li class="sticky-story__panel">
					<span class="sticky-story__number" aria-hidden="true">{i + 1}</span>
					<h3 class="sticky-story__title">{panel.title}</h3>
					<p class="sticky-story__body">{panel.body}</p>
				</li>
			{/each}
		</ol>
	</div>
</section>

<style>
	.sticky-story {
		display: grid;
		gap: 2rem;
		padding-block: clamp(2rem, 6vw, 5rem);
		padding-inline: clamp(1rem, 4vw, 3rem);
	}
	.sticky-story__eyebrow {
		margin: 0 0 0.5rem;
		font-size: 0.875rem;
		letter-spacing: 0.08em;
		text-transform: uppercase;
		opacity: 0.75;
	}
	.sticky-story__heading {
		margin: 0;
		font-size: clamp(1.75rem, 4vw, 3rem);
		line-height: 1.1;
	}
	.sticky-story__layout {
		display: grid;
		gap: 2rem;
	}
	.sticky-story__figure {
		margin: 0;
	}
	.sticky-story__image,
	.sticky-story__placeholder {
		display: block;
		width: 100%;
		aspect-ratio: 4 / 3;
		object-fit: cover;
		border-radius: 0.75rem;
	}
	.sticky-story__placeholder {
		background: linear-gradient(135deg, color-mix(in srgb, currentColor 18%, transparent), color-mix(in srgb, currentColor 6%, transparent));
	}
	.sticky-story__progress {
		height: 0.25rem;
		margin-top: 1rem;
		border-radius: 999px;
		background: color-mix(in srgb, currentColor 15%, transparent);
		overflow: hidden;
	}
	.sticky-story__bar {
		display: block;
		height: 100%;
		background: currentColor;
		transform-origin: left center;
		transform: scaleX(1);
	}
	.sticky-story__panels {
		display: grid;
		gap: 2rem;
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.sticky-story__panel {
		display: grid;
		gap: 0.5rem;
	}
	.sticky-story__number {
		font-size: 0.875rem;
		opacity: 0.75;
	}
	.sticky-story__title {
		margin: 0;
		font-size: 1.5rem;
	}
	.sticky-story__title,
	.sticky-story__body {
		overflow-wrap: anywhere;
	}
	.sticky-story__body {
		margin: 0;
		max-width: 38rem;
		line-height: 1.6;
	}

	/* Two columns from a tablet up on a screen tall enough to hold the visual (a short window stacks instead, so the picture is never cut off): the visual stays in view while the panels, each tall enough to be a screen's worth, scroll past it. */
	@media screen and (min-width: 48rem) and (min-height: 36rem) {
		.sticky-story__layout {
			grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
			gap: clamp(2rem, 5vw, 4rem);
			align-items: start;
		}
		.sticky-story__visual {
			position: sticky;
			top: 2rem;
		}
		.sticky-story__panels {
			gap: 0;
		}
		.sticky-story__panel {
			min-height: 80vh;
			align-content: center;
		}
	}

	/* Scroll-driven, where the browser has it and the visitor has not asked for less motion. Opacity and a transform only; nothing is ever fully hidden. */
	@supports (animation-timeline: view()) {
		@media screen and (prefers-reduced-motion: no-preference) {
			.sticky-story__layout {
				timeline-scope: --story-panels;
			}
			.sticky-story__panels {
				view-timeline: --story-panels block;
			}
			.sticky-story__bar {
				transform: scaleX(0);
				animation: sticky-story-fill linear both;
				animation-timeline: --story-panels;
				animation-range: contain 0% contain 100%;
			}
			.sticky-story__panel {
				animation: sticky-story-focus linear both;
				animation-timeline: view();
				animation-range: cover 0% cover 100%;
			}
		}
	}
	@keyframes sticky-story-fill {
		to {
			transform: scaleX(1);
		}
	}
	@keyframes sticky-story-focus {
		0% {
			opacity: 0.75;
		}
		35%,
		65% {
			opacity: 1;
		}
		100% {
			opacity: 0.75;
		}
	}

	/* Print is a page of text: nothing pinned, nothing dimmed, no minimum heights. */
	@media print {
		.sticky-story__layout {
			display: block;
		}
		.sticky-story__visual {
			position: static;
			margin-bottom: 1rem;
			break-inside: avoid;
		}
		.sticky-story__progress {
			display: none;
		}
		.sticky-story__panel {
			min-height: 0;
			break-inside: avoid;
			margin-bottom: 1rem;
		}
	}

	/* The editor's Edit mode holds everything at rest, so a panel is edited at full strength and in place. */
	:global(html[data-so-editing]) .sticky-story__panel,
	:global(html[data-so-editing]) .sticky-story__bar {
		animation: none !important;
		opacity: 1;
	}
	:global(html[data-so-editing]) .sticky-story__bar {
		transform: scaleX(1);
	}
</style>
`;
