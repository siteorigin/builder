<script>
	/**
	 * A product's options, inside Product details: a fieldset of radio buttons for each (as buttons or swatches), or a
	 * dropdown. A value that would make a sold-out combination, or one the product does not come in, says so and can still
	 * be chosen, so a visitor can go through it to another; buying it cannot.
	 */
	import { productAround } from './shop.svelte.js';
	import { visitorText } from './visitor-text.js';
	let { presentation = 'buttons', rootClass = '', groupClass = '', legendClass = '', optionClass = '', swatchClass = '' } = $props();
	const text = visitorText();
	const shop = productAround();
	const id = $props.id();
	const product = $derived(shop?.product);
	const chosen = (name) => shop.selected.find((s) => s.name === name)?.value;
	const note = (state) => (state === 'sold-out' ? text().shopSoldOut : state === 'missing' ? text().shopUnavailable : '');
	const COLOR = /^#[0-9a-f]{3,8}$/i;
</script>

{#if product && shop.hasChoices}
	<div class={['shop-options', rootClass]}>
		{#each product.options as option, o (option.id)}
			{#if presentation === 'dropdowns'}
				<div class={['shop-options__group', groupClass]}>
					<label class={['shop-options__legend', legendClass]} for="{id}-{o}">{option.name}</label>
					<select class={['shop-options__select', optionClass]} id="{id}-{o}" value={chosen(option.name)} onchange={(e) => shop.choose(option.name, e.currentTarget.value)}>
						{#each option.optionValues as value (value.id)}
							{@const state = shop.valueState(option.name, value.name)}
							<option value={value.name}>{value.name}{note(state) ? ` (${note(state)})` : ''}</option>
						{/each}
					</select>
				</div>
			{:else}
				<fieldset class={['shop-options__group', groupClass]}>
					<legend class={['shop-options__legend', legendClass]}>{option.name}: <span class="shop-options__chosen">{chosen(option.name)}</span></legend>
					<div class="shop-options__values">
						{#each option.optionValues as value (value.id)}
							{@const state = shop.valueState(option.name, value.name)}
							{@const color = presentation === 'swatches' && COLOR.test(value.swatch?.color ?? '') ? value.swatch.color : ''}
							<label class={['shop-options__value', color && 'shop-options__value--swatch', note(state) && 'shop-options__value--off', optionClass]}>
								<input type="radio" name="{id}-{o}" value={value.name} checked={chosen(option.name) === value.name} onchange={() => shop.choose(option.name, value.name)} />
								{#if color}<span class={['shop-options__swatch', swatchClass]} style:background-color={color}></span>{/if}
								<span class="shop-options__name">{value.name}</span>
								{#if note(state)}<span class="shop-options__note">{note(state)}</span>{/if}
							</label>
						{/each}
					</div>
				</fieldset>
			{/if}
		{/each}
	</div>
{/if}

<style>
	.shop-options {
		display: flex;
		flex-direction: column;
		gap: var(--so-space-md, 1rem);
	}
	.shop-options__group {
		display: flex;
		flex-direction: column;
		gap: var(--so-space-xs, 0.5rem);
		min-width: 0;
		margin: 0;
		padding: 0;
		border: 0;
	}
	.shop-options__legend {
		padding: 0;
		margin-block-end: var(--so-space-xs, 0.5rem);
		font-weight: 600;
	}
	.shop-options__chosen {
		font-weight: 400;
	}
	.shop-options__values {
		display: flex;
		flex-wrap: wrap;
		gap: var(--so-space-xs, 0.5rem);
	}
	.shop-options__value {
		position: relative;
		display: inline-flex;
		align-items: center;
		gap: 0.5em;
		min-height: 44px;
		box-sizing: border-box;
		padding: 0.5rem 1rem;
		border: 1px solid var(--so-color-control-edge, color-mix(in srgb, currentColor 52%, transparent));
		border-radius: var(--so-radius-md, 0);
		cursor: pointer;
	}
	:where(.shop-options__value) input {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		margin: 0;
		opacity: 0;
		cursor: pointer;
	}
	.shop-options__value:where(:has(input:checked)) {
		border-color: currentColor;
		box-shadow: inset 0 0 0 1px currentColor;
	}
	.shop-options__value:where(:has(input:focus-visible)) {
		outline: 3px solid var(--so-color-focus, currentColor);
		outline-offset: 2px;
	}
	:where(.shop-options__value--off) .shop-options__name {
		text-decoration: line-through;
	}
	.shop-options__note {
		font-size: 0.8125em;
	}
	.shop-options__swatch {
		width: 1.5rem;
		height: 1.5rem;
		border: 1px solid var(--so-color-control-edge, color-mix(in srgb, currentColor 52%, transparent));
		border-radius: 50%;
	}
	.shop-options__select {
		min-height: 44px;
		padding: 0.5rem 0.75rem;
		border: 1px solid var(--so-color-control-edge, color-mix(in srgb, currentColor 52%, transparent));
		border-radius: var(--so-radius-md, 0);
		background: transparent;
		color: inherit;
		font: inherit;
	}
</style>
