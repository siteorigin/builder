<script>
	/**
	 * What a shop component says in place of, or over, what it shows: loading, nothing found, or a read that failed, with
	 * a button to try it again. The placement's own words come first, then the site's: a Product details' own product that
	 * could not be read is the store not answering. The region is always in the page, so what changes in it is announced.
	 */
	import { productRetry } from './shop.svelte.js';
	import { visitorText } from './visitor-text.js';
	/* editor */
	import { connection, samples } from './shop-connection.js';
	/* /editor */
	let { status = 'ready', empty = false, sampled = false, loadingMessage = '', emptyMessage = '', errorMessage = '', retryLabel = '', retry, class: className = '' } = $props();
	const text = visitorText();
	const own = productRetry();
	const product = $derived(!!retry && retry === own);
	const message = $derived(
		status === 'loading'
			? loadingMessage || text().browseLoading
			: status === 'error'
				? errorMessage || (product ? text().storeFailed : text().browseFailed)
				: status === 'none' || (status === 'ready' && empty)
					? emptyMessage || text().browseNone
					: ''
	);
	const quiet = $derived(status === 'loading');
	/* editor */
	// A section placed on a page of a site with no store to read (#4224): what it shows are the editor's samples, and
	// visitors see none. Said in Edit and Preview alike, where the samples show; never in a component shown on its own.
	const storeless = !connection && !!samples && !samples.alone;
	// Site settings is the editor's: a page opened in a browser of its own has no editor to open them in.
	let framed = $state(false);
	$effect(() => {
		framed = window.parent !== window;
	});
	/* /editor */
</script>

<div class={['shop-note', !message && 'shop-note--silent', className]} role="status">{#if message}<p class={['shop-note__text', quiet && 'shop-note__text--quiet']}>{message}</p>{/if}</div>
{#if status === 'error' && retry}<button type="button" class="so-btn so-btn--secondary shop-note__retry" onclick={retry}>{retryLabel || text().browseRetry}</button>{/if}
<!-- editor -->{#if sampled}<p class="shop-note__sample" data-so-editor-only="">The store could not be reached, so these are sample products. <button type="button" onclick={retry}>{retryLabel || text().browseRetry}</button></p>{/if}<!-- /editor -->
<!-- editor -->{#if storeless}<p class="shop-note__sample" data-so-shop-samples="">These are sample products. Visitors will see none until a Shopify store is connected in Site settings &gt; Shopify store.{#if framed} <button type="button" data-so-shopify-settings="">Connect a store</button>{/if}</p>{/if}<!-- /editor -->

<style>
	.shop-note__text {
		margin: 0;
	}
	.shop-note__text--quiet {
		color: color-mix(in srgb, currentColor 76%, transparent);
	}
	.shop-note--silent {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip-path: inset(50%);
	}
	.shop-note__retry {
		align-self: start;
		justify-self: start;
	}
	/* editor */
	.shop-note__sample {
		margin: 0;
		padding: 0.5rem 0.75rem;
		border: 1px dashed currentColor;
		font-size: 0.875em;
	}
	:where(.shop-note__sample) button {
		font: inherit;
		text-decoration: underline;
		background: none;
		border: 0;
		color: inherit;
		cursor: pointer;
	}
	/* /editor */
</style>
