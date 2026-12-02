<script>
	/**
	 * A price, with the regular price struck through beside it while it is a sale: one in the same currency and strictly
	 * higher. `range` is for a card, whose variants may differ in price.
	 */
	import { isSalePrice } from '../shopify/index';
	import { price } from './shop.svelte.js';
	import { fill, visitorText } from './visitor-text.js';
	let { money = null, compareAt = null, from = false, showCompareAt = true, class: className = '', compareClass = '' } = $props();
	const text = visitorText();
	const now = $derived(price(money));
	const was = $derived(showCompareAt && isSalePrice(money, compareAt) ? price(compareAt) : '');
</script>

{#if now}
	<span class={['shop-price', className]}>
		<span class={['shop-price__now', was && 'shop-price__now--sale']}>{from ? fill(text().shopFrom, { price: now }) : now}</span>
		{#if was}<s class={['shop-price__was', compareClass]}><span class="so-visually-hidden">{text().shopWas} </span>{was}</s>{/if}
	</span>
{/if}

<style>
	.shop-price {
		display: inline-flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 0.25em 0.5em;
		font-variant-numeric: tabular-nums;
	}
	.shop-price__now {
		font-weight: 600;
	}
	.shop-price__was {
		color: color-mix(in srgb, currentColor 76%, transparent);
		font-weight: 400;
	}
</style>
