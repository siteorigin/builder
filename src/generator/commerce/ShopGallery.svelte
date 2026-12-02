<script>
	/**
	 * A product's pictures, inside Product details: the one of the variant chosen, until the visitor picks another from the
	 * thumbnails. Choosing another variant shows its own picture again.
	 */
	import { picture, productAround } from './shop.svelte.js';
	import { fill, visitorText } from './visitor-text.js';
	let { showThumbnails = true, beside = false, rootClass = '', imageClass = '', thumbnailsClass = '', thumbnailClass = '' } = $props();
	const text = visitorText();
	const shop = productAround();
	const product = $derived(shop?.product);
	const images = $derived.by(() => {
		if (!product) return [];
		const all = [shop.variant?.image, ...product.images.nodes, product.featuredImage].filter((i) => i && picture(i));
		const own = product.images.nodes.filter((i) => picture(i));
		// In the product's own order, with a variant's picture that is not among them first.
		const extra = all.filter((i) => !own.some((o) => o.url === i.url));
		return [...extra.filter((i, n) => extra.findIndex((x) => x.url === i.url) === n), ...own];
	});
	const variantImage = $derived(shop?.variant?.image?.url ?? '');
	/** The thumbnail picked, and the variant's picture it was picked over. */
	let picked = $state.raw({ url: '', over: '' });
	const shown = $derived(images.find((i) => picked.over === variantImage && i.url === picked.url) ?? images.find((i) => i.url === variantImage) ?? images[0]);
</script>

{#if product}
	<div class={['shop-gallery', beside && 'shop-gallery--beside', rootClass]}>
		<div class="shop-gallery__frame">
			{#if shown}<img class={['shop-gallery__image', imageClass]} {...picture(shown, '(min-width: 768px) 50vw, 100vw')} alt={shown.altText || product.title} />{:else}<div class={['shop-gallery__image', imageClass]}></div>{/if}
		</div>
		{#if showThumbnails && images.length > 1}
			<ul class={['shop-gallery__thumbnails', thumbnailsClass]}>
				{#each images as image, i (image.url)}
					<li>
						<button type="button" class={['shop-gallery__thumbnail', thumbnailClass]} aria-label={fill(text().shopImage, { index: i + 1, count: images.length })} aria-pressed={image.url === shown?.url} onclick={() => (picked = { url: image.url, over: variantImage })}>
							<img {...picture(image, '96px')} alt="" loading="lazy" />
						</button>
					</li>
				{/each}
			</ul>
		{/if}
	</div>
{/if}

<style>
	.shop-gallery {
		display: flex;
		flex-direction: column;
		gap: var(--so-space-sm, 0.75rem);
		min-width: 0;
	}
	.shop-gallery__frame {
		min-width: 0;
	}
	.shop-gallery__image {
		display: block;
		width: 100%;
		height: auto;
		aspect-ratio: 1;
		object-fit: cover;
		border-radius: var(--so-radius-lg, 0);
		background: var(--so-color-surface-alt, color-mix(in srgb, currentColor 6%, transparent));
	}
	.shop-gallery__thumbnails {
		display: flex;
		flex-wrap: wrap;
		gap: var(--so-space-xs, 0.5rem);
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.shop-gallery__thumbnail {
		display: block;
		width: 72px;
		height: 72px;
		padding: 0;
		overflow: hidden;
		border: 1px solid color-mix(in srgb, currentColor 20%, transparent);
		border-radius: var(--so-radius-sm, 0);
		background: none;
		color: inherit;
		cursor: pointer;
	}
	.shop-gallery__thumbnail:where([aria-pressed='true']) {
		outline: 2px solid currentColor;
		outline-offset: 1px;
	}
	.shop-gallery__thumbnail:where(:focus-visible) {
		outline: 3px solid var(--so-color-focus, currentColor);
		outline-offset: 3px;
	}
	:where(.shop-gallery__thumbnail) img {
		display: block;
		width: 100%;
		height: 100%;
		object-fit: cover;
	}
	@media (min-width: 768px) {
		.shop-gallery--beside {
			flex-direction: row-reverse;
			align-items: start;
		}
		:where(.shop-gallery--beside) .shop-gallery__frame {
			flex: 1;
		}
		:where(.shop-gallery--beside) .shop-gallery__thumbnails {
			flex-direction: column;
			flex: none;
		}
	}
</style>
