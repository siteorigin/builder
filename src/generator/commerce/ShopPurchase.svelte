<script>
	/**
	 * How many to buy and the Add to cart button, inside Product details. The button works only for a combination Shopify
	 * says can be bought. Price and stock are announced as options change, and so is what came of adding.
	 */
	import { addToCart, cartAround, price, productAround } from './shop.svelte.js';
	import { visitorText } from './visitor-text.js';
	let { showQuantity = true, quantityLabel = '', buttonLabel = '', rootClass = '', quantityClass = '', buttonClass = '', stockClass = '' } = $props();
	const text = visitorText();
	const shop = productAround();
	const cart = cartAround();
	const id = $props.id();
	let quantity = $state(1);
	let busy = $state(false);
	let result = $state.raw({ of: '', message: '' });
	const amount = $derived(Math.min(99, Math.max(1, Math.round(Number(quantity)) || 1)));
	const state = $derived(shop?.state ?? 'checking');
	const stock = $derived(
		{ available: text().shopInStock, 'sold-out': text().shopSoldOut, missing: text().shopNoChoice, checking: text().browseLoading, failed: text().storeFailed, unsupported: text().shopSubscription }[state]
	);
	// What adding one variant came to is never shown beside another.
	const message = $derived(result.of === (shop?.variant?.id ?? '') ? result.message : '');

	async function add() {
		const variant = shop.variant;
		if (busy || state !== 'available' || shop.sampled || !variant) return;
		busy = true;
		result = { of: variant.id, message: text().shopAdding };
		const came = await addToCart(cart, variant.id, amount);
		busy = false;
		result = { of: variant.id, message: { added: text().shopAdded, failed: text().shopAddFailed, 'no-cart': text().shopNoCart }[came] };
	}
</script>

{#if shop?.product}
	<div class={['shop-buy', rootClass]}>
		<p class={['shop-buy__stock', stockClass]} role="status"><span class="so-visually-hidden">{price(shop.variant?.price)} </span>{stock}</p>
		{#if state === 'failed'}<button type="button" class="so-btn so-btn--secondary" onclick={shop.retry}>{text().browseRetry}</button>{/if}
		<div class="shop-buy__row">
			{#if showQuantity}
				<div class={['shop-buy__quantity', quantityClass]} role="group" aria-labelledby="{id}-q">
					<label class="so-visually-hidden" id="{id}-q" for="{id}-n">{quantityLabel || text().shopQuantity}</label>
					<button type="button" aria-label={text().shopLess} disabled={amount <= 1} onclick={() => (quantity = amount - 1)}>−</button>
					<input id="{id}-n" type="number" inputmode="numeric" min="1" max="99" step="1" bind:value={quantity} onblur={() => (quantity = amount)} />
					<button type="button" aria-label={text().shopMore} disabled={amount >= 99} onclick={() => (quantity = amount + 1)}>+</button>
				</div>
			{/if}
			<button type="button" class={['so-btn', 'so-btn--primary', 'shop-buy__button', buttonClass]} disabled={state !== 'available' || busy} onclick={add}>{state === 'sold-out' ? text().shopSoldOut : buttonLabel || text().shopAdd}</button>
		</div>
		<p class={['shop-buy__result', !message && 'so-visually-hidden']} role="status">{message}</p>
	</div>
{/if}

<style>
	.shop-buy {
		display: flex;
		flex-direction: column;
		align-items: start;
		gap: var(--so-space-sm, 0.75rem);
	}
	.shop-buy__stock,
	.shop-buy__result {
		margin: 0;
	}
	.shop-buy__row {
		display: flex;
		flex-wrap: wrap;
		gap: var(--so-space-sm, 0.75rem);
		width: 100%;
	}
	.shop-buy__button {
		flex: 1 1 12rem;
		min-height: 44px;
		justify-content: center;
	}
	.shop-buy__quantity {
		display: inline-flex;
		align-items: stretch;
		border: 1px solid var(--so-color-control-edge, color-mix(in srgb, currentColor 52%, transparent));
		border-radius: var(--so-radius-md, 0);
	}
	:where(.shop-buy__quantity) button,
	:where(.shop-buy__quantity) input {
		min-width: 44px;
		min-height: 44px;
		border: 0;
		background: transparent;
		color: inherit;
		font: inherit;
		text-align: center;
	}
	:where(.shop-buy__quantity) input {
		width: 3rem;
		appearance: textfield;
	}
	:where(.shop-buy__quantity) button {
		cursor: pointer;
	}
	:where(.shop-buy__quantity) button:where(:disabled) {
		opacity: 0.4;
		cursor: default;
	}
</style>
