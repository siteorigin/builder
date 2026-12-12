<script>
	/**
	 * A product in a list: its picture, title, price and badge, and optionally a Quick add. The title is the link to the
	 * product's page; the button is beside it, never inside it. Quick add adds a product that has one variant, and leads to
	 * the product's page when there is a choice to make. A featured card lays its picture's frame and its text side by side,
	 * and a theme can name each (`frameClass`, `bodyClass`), as it names the card and what is in it.
	 */
	import { onDestroy } from 'svelte';
	import { isSalePrice } from '../shopify/index';
	import { addToCart, cartAround, marketAround, picture, productHref, quickAdd } from './shop.svelte.js';
	import ShopPrice from './ShopPrice.svelte';
	import { visitorText } from './visitor-text.js';
	let {
		product,
		heading = 'h3',
		featured = false,
		sample = false,
		showVendor = false,
		showBadge = true,
		quickAddOn = false,
		quickAddLabel = '',
		cardClass = '',
		frameClass = '',
		bodyClass = '',
		imageClass = '',
		titleClass = '',
		vendorClass = '',
		priceClass = '',
		badgeClass = '',
		actionClass = ''
	} = $props();
	const text = visitorText();
	const cart = cartAround();
	const market = marketAround();
	const range = $derived(product.priceRange);
	const least = $derived(range?.minVariantPrice);
	const image = $derived(picture(product.featuredImage, featured ? '(min-width: 768px) 50vw, 100vw' : '(min-width: 1024px) 25vw, (min-width: 768px) 33vw, 50vw'));
	const differs = $derived(!!least && !!range.maxVariantPrice && least.amount !== range.maxVariantPrice.amount);
	// A range of compare-at prices belongs to no one variant, so a card of several prices shows none.
	const compareAt = $derived(differs ? null : product.compareAtPriceRange?.maxVariantPrice);
	const sale = $derived(isSalePrice(least, compareAt));

	let state = $state('');
	let message = $state('');
	const control = new AbortController();
	onDestroy(() => control.abort());
	async function add(event) {
		if (state === 'busy' || sample) return;
		const button = event.currentTarget;
		state = 'busy';
		message = text().shopAdding;
		let found;
		try {
			found = await quickAdd(product.id, control.signal, market?.active);
		} catch {
			if (!control.signal.aborted) ((state = ''), (message = text().shopAddFailed));
			return;
		}
		if (found.state === 'choose') {
			state = '';
			message = '';
			// The product's own page has the options to choose from.
			button.closest('.shop-card')?.querySelector('.shop-card__link')?.click();
			return;
		}
		const result = found.state === 'add' ? await addToCart(cart, found.id, 1) : found.state;
		if (control.signal.aborted) return;
		state = '';
		message = { added: text().shopAdded, failed: text().shopAddFailed, 'no-cart': text().shopNoCart, 'sold-out': text().shopSoldOut }[result];
	}
</script>

<article class={['shop-card', featured && 'shop-card--featured', cardClass]}>
	<div class={['shop-card__frame', frameClass]}>
		{#if image}<img class={['shop-card__image', imageClass]} {...image} alt={product.featuredImage.altText || ''} loading="lazy" decoding="async" />{:else}<div class={['shop-card__image', imageClass]}></div>{/if}
		{#if showBadge && !product.availableForSale}<span class={['shop-card__badge', badgeClass]}>{text().shopSoldOut}</span>{:else if showBadge && sale}<span class={['shop-card__badge', badgeClass]}>{text().shopSale}</span>{/if}
	</div>
	<div class={['shop-card__body', bodyClass]}>
		{#if showVendor && product.vendor}<p class={['shop-card__vendor', vendorClass]}>{product.vendor}</p>{/if}
		<svelte:element this={heading} class={['shop-card__title', titleClass]}><a class="shop-card__link" href={productHref(product.handle)}>{product.title}</a></svelte:element>
		<ShopPrice money={least} {compareAt} from={differs} class={priceClass} />
		{#if quickAddOn}
			<button type="button" class={['so-btn', 'so-btn--secondary', 'shop-card__add', actionClass]} disabled={!product.availableForSale || state === 'busy'} onclick={add}>
				{product.availableForSale ? quickAddLabel || text().shopAdd : text().shopSoldOut}<span class="so-visually-hidden">: {product.title}</span>
			</button>
			<p class={['shop-card__status', !message && 'so-visually-hidden']} role="status">{message}</p>
		{/if}
	</div>
</article>

<style>
	.shop-card {
		display: flex;
		flex-direction: column;
		gap: var(--so-space-sm, 0.75rem);
		min-width: 0;
	}
	.shop-card__frame {
		position: relative;
	}
	.shop-card__image {
		display: block;
		width: 100%;
		height: auto;
		aspect-ratio: 4 / 5;
		object-fit: cover;
		border-radius: var(--so-radius-md, 0);
		background: var(--so-color-surface-alt, color-mix(in srgb, currentColor 6%, transparent));
	}
	.shop-card__badge {
		position: absolute;
		inset-block-start: var(--so-space-xs, 0.5rem);
		inset-inline-start: var(--so-space-xs, 0.5rem);
		padding: 0.25em 0.75em;
		border-radius: var(--so-radius-pill, 999px);
		background: var(--so-color-surface, #fff);
		color: var(--so-color-text, #111);
		font-size: 0.8125rem;
		font-weight: 600;
	}
	.shop-card__body {
		display: flex;
		flex-direction: column;
		align-items: start;
		gap: var(--so-space-2xs, 0.375rem);
		min-width: 0;
	}
	.shop-card__vendor,
	.shop-card__status {
		margin: 0;
		color: color-mix(in srgb, currentColor 76%, transparent);
		font-size: 0.875rem;
	}
	/*
	 * The title is a theme's card title, and a featured card's is its second heading, at every width. Without them it
	 * keeps the card's own size and weight, and what it inherits for the rest.
	 */
	.shop-card__title {
		margin: 0;
		font-family: var(--so-text-card-title-family, inherit);
		font-size: var(--so-text-card-title-size, 1.0625rem);
		line-height: var(--so-text-card-title-line-height, 1.35);
		font-weight: var(--so-text-card-title-weight, 600);
		letter-spacing: var(--so-text-card-title-tracking, inherit);
		text-transform: var(--so-text-card-title-transform, inherit);
		font-feature-settings: var(--so-text-card-title-features, inherit);
		font-variation-settings: var(--so-text-card-title-variations, inherit);
		overflow-wrap: anywhere;
	}
	:where(.shop-card--featured) .shop-card__title {
		font-family: var(--so-text-h2-family, inherit);
		font-size: var(--so-text-h2-size, 1.0625rem);
		line-height: var(--so-text-h2-line-height, 1.35);
		font-weight: var(--so-text-h2-weight, 600);
		letter-spacing: var(--so-text-h2-tracking, inherit);
		text-transform: var(--so-text-h2-transform, inherit);
		font-feature-settings: var(--so-text-h2-features, inherit);
		font-variation-settings: var(--so-text-h2-variations, inherit);
	}
	.shop-card__link {
		color: inherit;
		text-decoration: none;
	}
	.shop-card__link:where(:hover) {
		text-decoration: underline;
		text-underline-offset: 0.2em;
	}
	.shop-card__add {
		margin-block-start: var(--so-space-xs, 0.5rem);
		min-height: 44px;
	}
	@media (min-width: 768px) {
		.shop-card--featured {
			display: grid;
			grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
			align-items: center;
			gap: var(--so-space-2xl, 3rem);
		}
		:where(.shop-card--featured) .shop-card__title {
			font-size: var(--so-text-h2-size, 2rem);
			line-height: var(--so-text-h2-line-height, 1.2);
		}
	}
</style>
