<script>
	/** Says in the editor why a block shows nothing: it is outside the section it belongs in. Visitors see nothing. */
	let { needs = '' } = $props();
</script>

<!-- editor --><p class="shop-hint" data-so-editor-only="">This block works inside a {needs} section. Move it there to see it.</p><!-- /editor -->

<style>
	/* editor */
	.shop-hint {
		margin: 0;
		padding: 0.75rem 1rem;
		border: 1px dashed currentColor;
		font-size: 0.875rem;
	}
	/* /editor */
</style>
