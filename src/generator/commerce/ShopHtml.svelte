<script>
	/**
	 * A merchant's description, from the tree readDescription makes of it (../shopify/description.ts): only its own list
	 * of elements, with every word as text. Nothing here puts HTML into the page.
	 */
	import Self from './ShopHtml.svelte';
	let { nodes = [] } = $props();
</script>

{#each nodes as node, i (i)}{#if typeof node === 'string'}{node}{:else if node.tag === 'br' || node.tag === 'hr'}<svelte:element this={node.tag} />{:else if node.tag === 'a'}<a href={node.href} rel="noopener nofollow"><Self nodes={node.children} /></a>{:else}<svelte:element this={node.tag} colspan={node.colspan} rowspan={node.rowspan}><Self nodes={node.children} /></svelte:element>{/if}{/each}
