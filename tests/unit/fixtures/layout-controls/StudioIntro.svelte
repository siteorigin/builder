<script>
	let { class: className = '', heading = 'Made by hand', text = 'Pots thrown in a small studio.', layout = 'split', so_o } = $props();
</script>

<section class={['intro', className]}>
	<div class={['intro-row', layout, so_o?.row]} data-so-part="row">
		<div class={['intro-copy', so_o?.copy]} data-so-part="copy">
			<h2>{heading}</h2>
			<p>{text}</p>
		</div>
		<div class={['intro-aside', so_o?.aside]} data-so-part="aside">
			<p>Open Tuesday to Saturday</p>
		</div>
	</div>
</section>

<style>
	.intro {
		padding: 64px 24px;
	}
	.intro-row {
		--copy-share: 6;
		display: grid;
		gap: 24px;
	}
	.intro-aside {
		min-height: 220px;
		padding: 24px;
		background: #e6ded1;
	}
	@media (min-width: 768px) {
		.intro-row.split {
			grid-template-columns: repeat(12, minmax(0, 1fr));
		}
		.split > .intro-copy {
			grid-column: span var(--copy-share);
		}
		.split > .intro-aside {
			grid-column: span calc(12 - var(--copy-share));
		}
	}
</style>
