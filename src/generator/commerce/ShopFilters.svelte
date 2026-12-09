<script>
	/**
	 * A collection's sort and Shopify's own filters, inside a Product grid. The values and their counts are Shopify's for
	 * the whole collection as it is filtered, never worked out from the products on the page.
	 */
	import { priceFilter, readFilter, isPriceFilter, PRODUCT_SORTS } from '../shopify/index';
	import { gridAround } from './shop.svelte.js';
	import { visitorText } from './visitor-text.js';
	let { showSort = true, showFilters = true, rootClass = '', groupClass = '', legendClass = '', optionClass = '', sortClass = '', clearClass = '' } = $props();
	const text = visitorText();
	const grid = gridAround();
	const id = $props.id();
	const SORTS = { featured: 'shopSortFeatured', 'best-selling': 'shopSortBest', newest: 'shopSortNewest', 'price-up': 'shopSortPriceUp', 'price-down': 'shopSortPriceDown', 'title-up': 'browseAscending', 'title-down': 'browseDescending' };
	const groups = $derived((grid?.filters ?? []).filter((f) => f.type === 'PRICE_RANGE' || f.values.length));
	const chosen = $derived(grid?.view.filters ?? []);
	const range = $derived(chosen.map((f) => (isPriceFilter(f) ? readFilter(f).price : null)).find(Boolean));
	let wrong = $state(false);

	function setPrice(event) {
		event.preventDefault();
		const data = new FormData(event.currentTarget);
		const [min, max] = [String(data.get('min') ?? ''), String(data.get('max') ?? '')];
		const input = priceFilter(min, max);
		wrong = !input && !!(min.trim() || max.trim());
		if (!wrong) grid.price(input);
	}
</script>

{#if grid?.canSort}
	<div class={['shop-filters', rootClass]}>
		{#if showSort}
			<div class={['shop-filters__sort', sortClass]}>
				<label for="{id}-sort">{text().browseSort}</label>
				<select id="{id}-sort" value={grid.view.sort} onchange={(e) => grid.sort(e.currentTarget.value)}>
					{#each PRODUCT_SORTS as sort (sort)}<option value={sort}>{text()[SORTS[sort]]}</option>{/each}
				</select>
			</div>
		{/if}
		{#if showFilters}
			{#each groups as group (group.id)}
				<fieldset class={['shop-filters__group', groupClass]}>
					<legend class={['shop-filters__legend', legendClass]}>{group.label}</legend>
					{#if group.type === 'PRICE_RANGE'}
						<form class="shop-filters__price" onsubmit={setPrice}>
							<label>{text().browseMin}<input name="min" inputmode="decimal" autocomplete="off" value={range?.min ?? ''} aria-invalid={wrong || undefined} aria-describedby={wrong ? `${id}-wrong` : undefined} /></label>
							<label>{text().browseMax}<input name="max" inputmode="decimal" autocomplete="off" value={range?.max ?? ''} aria-invalid={wrong || undefined} aria-describedby={wrong ? `${id}-wrong` : undefined} /></label>
							<button type="submit" class="so-btn so-btn--secondary">{text().shopApply}</button>
							{#if wrong}<p class="shop-filters__wrong" id="{id}-wrong" role="alert">{text().browseRange}</p>{/if}
						</form>
					{:else}
						{#each group.values as value (value.id)}
							{@const on = chosen.includes(value.input)}
							<label class={['shop-filters__option', optionClass]}>
								<input type="checkbox" checked={on} disabled={!on && value.count === 0} onchange={() => grid.toggle(value.input)} />
								<span>{value.label}</span><span class="shop-filters__count">({value.count})</span>
							</label>
						{/each}
					{/if}
				</fieldset>
			{/each}
			{#if chosen.length}<button type="button" class={['so-btn', 'so-btn--text', clearClass]} onclick={() => ((wrong = false), grid.clear())}>{text().browseClear}</button>{/if}
		{/if}
	</div>
{/if}

<style>
	.shop-filters {
		display: flex;
		flex-direction: column;
		align-items: start;
		gap: var(--so-space-md, 1rem);
	}
	.shop-filters__sort,
	.shop-filters__group {
		display: flex;
		flex-direction: column;
		gap: var(--so-space-xs, 0.5rem);
		width: 100%;
		min-width: 0;
		margin: 0;
		padding: 0;
		border: 0;
	}
	.shop-filters__legend {
		padding: 0;
		margin-block-end: var(--so-space-xs, 0.5rem);
		font-weight: 600;
	}
	.shop-filters__option {
		display: flex;
		align-items: center;
		gap: 0.5em;
		min-height: 32px;
	}
	.shop-filters__count {
		color: color-mix(in srgb, currentColor 76%, transparent);
	}
	.shop-filters__price {
		display: flex;
		flex-wrap: wrap;
		align-items: end;
		gap: var(--so-space-xs, 0.5rem);
	}
	:where(.shop-filters__price) label {
		display: flex;
		flex-direction: column;
		gap: 0.25rem;
		font-size: 0.875rem;
	}
	:where(.shop-filters__price) input,
	:where(.shop-filters__sort) select {
		box-sizing: border-box;
		min-height: 44px;
		padding: 0.5rem 0.75rem;
		border: 1px solid var(--so-color-control-edge, color-mix(in srgb, currentColor 52%, transparent));
		border-radius: var(--so-radius-md, 0);
		background: transparent;
		color: inherit;
		font: inherit;
	}
	:where(.shop-filters__price) input {
		width: 6.5rem;
	}
	.shop-filters__wrong {
		flex-basis: 100%;
		margin: 0;
	}
</style>
