<script>
	/** The description of the product around it, read without trusting its HTML; one too large to read is shown as plain text. */
	import { readDescription } from '../shopify/index';
	import { productAround } from './shop.svelte.js';
	import ShopHtml from './ShopHtml.svelte';
	let { class: className = '' } = $props();
	const shop = productAround();
	const nodes = $derived(shop?.product ? (readDescription(shop.product.descriptionHtml) ?? [{ tag: 'p', children: [shop.product.description] }]) : []);
</script>

{#if nodes.length}<div class={['shop-description', 'so-richtext', className]}><ShopHtml {nodes} /></div>{/if}

<style>
	.shop-description {
		overflow-wrap: anywhere;
	}
</style>
