import { IMAGE_APPEAR_PRESETS, type ComponentDefinition, type ProjectState } from '@shared/types';
import { ofFrozen } from '@shared/frozen';
import { ICONS } from '@shared/icons';
import { assetIconPath, parseAssetIcon, resolveAssetIcon } from '@shared/asset-icons';
import { PAGE_CHANGE_EVENT } from '@shared/integrations';
import { derived } from './cache';

/**
 * Small, ordinary Svelte helpers written into every generated project.
 * They are part of the portable source and contain no editor instrumentation.
 */

/**
 * The Link helper. Visitors never see a button without a destination: it would look clickable and do nothing.
 * Only its anchor ID stays, so links to it still land. The editor's preview variant (`instrument`) shows such a
 * button instead, marked for the bridge to flag in Edit and hide in Preview. That includes a button a code
 * component places, which a click selects through its placement.
 */
export function linkSvelte(instrument = false): string {
  const unlinked = instrument
    ? `<span class={[kind, className]} data-so-unlinked="" title="No link yet. Visitors won’t see this button until it goes somewhere." {...rest}>{@render children?.()}</span>`
    : '{#if rest.id}<span id={rest.id}></span>{/if}';
  // In the editor's preview the price is no part of the words: editing the button's words on the canvas leaves it out.
  const priceMark = instrument ? ' data-so-aside="" contenteditable="false"' : '';
  return `<script>
	/**
	 * Renders a resolved link. Site-relative links go through SvelteKit's resolve(), so the site also
	 * works when it is published under a sub-path. A button without a destination but with a click handler
	 * (from your own code) is a real button, and so is a \`so_control\` (one that changes what its component shows),
	 * whatever it looks like; a button with neither is left out (keeping only its id, so links to it still land).
	 * Other links without a destination render as their text. With \`card\` (a tag), the link is a
	 * whole container: an anchor around everything inside it, or that tag when there is nowhere to go. With \`inline\`,
	 * it is the words of a text (a linked heading): a bare anchor inside the text's own tag, so the theme's heading link
	 * styles reach it, or the words alone when there is nowhere to go. A link to one
	 * of the site's documents downloads it under its own file name, unless it opens it (\`mime\`). A link whose clicks the site's analytics count
	 * (\`event\`: a name, or empty for the link's own words) says so in data-siteorigin-event, which the site's click listener reads.
	 * A hosted payment link with a price label (\`price\`) shows it after its words, in brackets, on a button or a link.
	 */
	import { resolve } from '$app/paths';
	let { link = null, appearance = '', card = '', inline = false, so_control = false, class: className = '', children, ...rest } = $props();
	const safe = $derived(typeof link?.href === 'string' && /^(https?:|mailto:|tel:|#|\\/)/i.test(link.href) ? link.href : null);
	const href = $derived(safe ? (safe.startsWith('/') && !safe.startsWith('//') ? resolve(safe) : safe) : null);
	// A new tab's security tokens, then what the author said about the site, each once: a link given a new tab by
	// code ({ ...link, newTab: true }) still gets them.
	const rel = $derived([...new Set([...(link?.newTab ? ['noopener', 'noreferrer'] : []), ...(typeof link?.rel === 'string' ? link.rel.split(/\\s+/) : [])].filter(Boolean))].join(' ') || undefined);
	const download = $derived(href && safe.startsWith('/') && typeof link?.download === 'string' && link.download ? link.download : undefined);
	// A file the link opens rather than downloads: its MIME type.
	const mime = $derived(href && safe.startsWith('/') && typeof link?.mime === 'string' && link.mime ? link.mime : undefined);
	// A link whose clicks the site's analytics count: the event's name, or empty for the link's own words.
	const event = $derived(typeof link?.event === 'string' ? link.event : undefined);
	// A payment link's price label (\`USD 50\`), shown after the link's words, so the button says what checkout costs.
	const price = $derived(href && typeof link?.price === 'string' && link.price.trim() ? link.price.trim() : '');
	const BUTTONS = ['primary', 'secondary', 'text', 'light'];
	const button = $derived(BUTTONS.includes(appearance));
	const kind = $derived(button ? \`so-btn so-btn--\${appearance}\` : appearance === 'plain' ? 'so-plain-link' : 'so-link');
</script>

{#if card}
	{#if href}
		<a
			{href}
			{download}
			type={mime}
			class={['so-card-link', className]}
			target={link?.newTab ? '_blank' : undefined}
			{rel}
			data-siteorigin-event={event}
			{...rest}>{@render children?.()}</a
		>
	{:else}
		<svelte:element this={card} class={className} {...rest}>{@render children?.()}</svelte:element>
	{/if}
{:else if inline}
	{#if href}
		<a
			{href}
			{download}
			type={mime}
			target={link?.newTab ? '_blank' : undefined}
			{rel}
			data-siteorigin-event={event}
			{...rest}>{@render children?.()}{#if price}{' '}<span class="so-link-price"${priceMark}>({price})</span>{/if}</a
		>
	{:else}
		{@render children?.()}
	{/if}
{:else if href}
	<a
		{href}
		{download}
		type={mime}
		class={[kind, className]}
		target={link?.newTab ? '_blank' : undefined}
		{rel}
		data-siteorigin-event={event}
		{...rest}>{@render children?.()}{#if price}{' '}<span class="so-link-price"${priceMark}>({price})</span>{/if}</a
	>
{:else if (button || so_control) && typeof rest.onclick === 'function'}
	<button class={[kind, className]} {...rest} type={['submit', 'reset'].includes(String(rest.type ?? '').toLowerCase()) ? rest.type : 'button'}>{@render children?.()}</button>
{:else if button}
	${unlinked}
{:else}
	<span class={className} {...rest}>{@render children?.()}</span>
{/if}
`;
}

/** The Link helper as visitors get it. */
export const LINK_SVELTE = linkSvelte();

/**
 * The Image helper, with a frame where some image needs one: one that enters (`entrances`, a site with entrances:
 * settling in or revealing) or one whose picture drifts as the page scrolls (`parallax`, a site where some image has
 * parallax, see generator/parallax.ts), so the picture moves inside a box that never does. A site that needs neither
 * gets the plain helper.
 */
export function imageSvelte(entrances = false, parallax = false, zoom = false): string {
  const framing = entrances || parallax || zoom;
  const framedBy = [...(entrances ? ['entering'] : []), ...(parallax ? ['frame'] : []), ...(zoom ? ['zoom'] : [])];
  return `<script>
	/**
	 * Renders a resolved image, or a neutral placeholder when no image is chosen.
	 * Images in the first section of a page load eagerly with high priority (they are usually the
	 * largest thing on screen); everything else is lazy. \`fallbackAlt\` names what the image stands for when it
	 * has no alternative text of its own; a decorative image keeps an empty alt and says it as hidden text.
	 * An image with WebP or AVIF copies (\`sources\`) is a <picture>: the browser takes the first set it can show,
	 * at the width \`sizes\` says, and falls back to the image's own format. The <picture> lays out no box of its
	 * own, so the <img> sits in the layout, with its classes and attributes, as it does without one.${
     entrances
       ? `
	 * An image that enters (\`data-appear\`, settling in or revealing: see the site's entrances) sits in a frame
	 * instead: a <span> that is the image to the page (\`so-img\`, its classes and its attributes) and clips the
	 * <picture> that fills it, which clips the <img> that fills it in turn. The picture eases to its size, or the
	 * <picture> slides in from an edge while the <img> slides the other way, uncovering it in place, inside a box
	 * that never moves. Its placeholder shows at once.`
       : ''
   }${
     parallax
       ? `
	 * An image whose picture drifts as the page scrolls (\`frame\`, see generator/parallax.ts) sits in the same frame,
	 * marked \`so-px-frame\`, which the site's parallax rules move the picture inside.${
     entrances
       ? ` One that also enters (settling in
	 * or revealing) gives its entrance to the frame, which fades in, so the picture inside drifts all the while and
	 * never jumps.`
       : ''
   }`
       : ''
   }${
     zoom
       ? `
	 * An image that zooms on hover with nothing around it to clip it (\`zoom\`, see the Zoom image hover effect) sits
	 * in the same frame, so its picture scales inside the image's own edges.`
       : ''
   }
	 */
	import { asset } from '$app/paths';
	let { image = null, class: className = '', eager = false, sizes = '100vw', fallbackAlt = '', ${parallax ? 'frame = false, ' : ''}${zoom ? 'zoom = false, ' : ''}${entrances ? "'data-appear': appear = undefined, 'data-appear-stagger': stagger = undefined, 'data-appear-delay': delay = undefined, " : ''}...rest } = $props();${
    framing
      ? `${
          entrances
            ? `
	const entering = $derived(${JSON.stringify(IMAGE_APPEAR_PRESETS).replace(/"/g, "'").replace(/,/g, ', ')}.includes(appear));`
            : ''
        }
	const framed = $derived(${framedBy.length > 1 ? `(${framedBy.join(' || ')})` : framedBy[0]} && !!image?.src);${
    entrances
      ? `
	// The placeholder has nothing to settle or uncover: it shows at once. Any other entrance is the image's own, as ever.
	const entrance = $derived(entering && !image?.src ? {} : { 'data-appear': appear, 'data-appear-stagger': stagger, 'data-appear-delay': delay });`
      : ''
  }
	// In a frame, what only an <img> understands (how it loads, its load and error handlers, its words) stays on it;
	// the frame takes the rest (classes, styles, IDs, focus, roles and other handlers, which the picture's events
	// bubble to).
	const imageOnly = (key) => /^(onload|onerror|alt|crossorigin|usemap|ismap|loading|decoding|fetchpriority|referrerpolicy|elementtiming)$/i.test(key);
	const imageAttrs = $derived(Object.fromEntries(Object.entries(rest).filter(([key]) => imageOnly(key))));
	const frameAttrs = $derived(Object.fromEntries(Object.entries(rest).filter(([key]) => !imageOnly(key))));`
      : ''
  }
	const fallback = $derived(String(fallbackAlt ?? '').trim());
	// A picture's own words describe a picture. With none chosen, the slot is an empty box: only the caller's fallback
	// (the name a link or control around it needs) is announced, never the sample description the slot came with.
	const label = $derived(image?.decorative ? '' : image?.src ? String(image?.alt ?? '').trim() || fallback : fallback);
	// On the server asset() is relative to the page rendered ("./assets/logo.svg" on Home), and when the page starts
	// Svelte keeps an <img>'s src and srcset as the server wrote them. A lazy picture resolves its address only once it
	// is near the screen, and a picture in the layout (a shared header or footer) is never drawn again, so after the
	// visitor moves to another page first ("/planning/fees/") that address would lead nowhere. Once the page has
	// started, a site file's address is written again in full, which leads to the same file from every page. It has
	// to differ from what the page started with, or Svelte would not write it: in the browser asset() already gives
	// the address from the root.
	let started = $state(false);
	$effect(() => {
		started = true;
	});
	const url = (path) => {
		if (!path.startsWith('/') || path.startsWith('//')) return path;
		const file = asset(path.slice(1));
		if (!started) return file;
		// A page with no address of its own (about:blank) has nothing to resolve it from.
		try {
			return new URL(file, location.href).href;
		} catch {
			return file;
		}
	};
	const local = (set) =>
		set
			.split(', ')
			.map((candidate) => {
				const [path, width] = candidate.split(' ');
				return \`\${url(path)} \${width}\`;
			})
			.join(', ');
	const srcset = $derived(typeof image?.srcset === 'string' && image.srcset ? local(image.srcset) : undefined);
	// A lazy picture is selected after layout. Use its actual width when a fluid placement falls back to
	// the viewport, keeping that estimate for older browsers. The eager hero must match its head preload.
	const pictureSizes = $derived(
		!eager && srcset && image?.width && image?.height && typeof sizes === 'string'
			&& /(?:^|,)\\s*100vw\\s*$/i.test(sizes) && !/^\\s*auto\\b/i.test(sizes) ? 'auto, ' + sizes : sizes
	);
	const sources = $derived(
		Array.isArray(image?.sources)
			? image.sources.filter((s) => typeof s?.type === 'string' && typeof s?.srcset === 'string' && s.srcset).map((s) => ({ type: s.type, srcset: local(s.srcset) }))
			: []
	);
</script>

{#snippet picture(${framing ? 'cls, attrs' : ''})}
	<img
		src={url(image.src)}
		{srcset}
		sizes={srcset ? pictureSizes : undefined}
		alt={label}
		width={image.width}
		height={image.height}
		loading={eager ? 'eager' : 'lazy'}
		fetchpriority={eager ? 'high' : undefined}
		decoding={eager ? undefined : 'async'}
		${framing ? `class={cls}${entrances ? (parallax ? '\n\t\t{...(frame ? {} : entrance)}' : '\n\t\t{...entrance}') : ''}\n\t\t{...attrs}` : "class={['so-img', className]}\n\t\t{...rest}"}
	/>
{/snippet}

{#if image?.src}${
    framing
      ? `
	{#if framed}
		<span class={['so-img', 'so-img-frame', ${parallax ? "frame && 'so-px-frame', " : ''}className]} {...frameAttrs}${entrances && parallax ? ' {...(frame ? entrance : {})}' : ''}>
			<picture class="so-img-mask">
				{#each sources as source (source.type)}
					<source type={source.type} srcset={source.srcset} sizes={pictureSizes} />
				{/each}
				{@render picture(undefined, imageAttrs)}
			</picture>
		</span>
	{:else if sources.length}`
      : `
	{#if sources.length}`
  }
		<picture>
			{#each sources as source (source.type)}
				<source type={source.type} srcset={source.srcset} sizes={pictureSizes} />
			{/each}
			{@render picture(${framing ? "['so-img', className], rest" : ''})}
		</picture>
	{:else}
		{@render picture(${framing ? "['so-img', className], rest" : ''})}
	{/if}
	{#if image.decorative && fallback}<span class="so-visually-hidden">{fallback}</span>{/if}
{:else}
	<div
		class={['so-img', 'so-img--placeholder', className]}
		role={label ? 'img' : undefined}
		aria-label={label || undefined}
		aria-hidden={label ? undefined : 'true'}${entrances ? '\n\t\t{...entrance}' : ''}
		{...rest}
	>
		<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
			<rect x="3" y="3" width="18" height="18" rx="2" />
			<circle cx="9" cy="9" r="2" />
			<path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21" />
		</svg>
	</div>
	{#if image?.decorative && fallback}<span class="so-visually-hidden">{fallback}</span>{/if}
{/if}

<style>
	/* A <picture> of sources is laid out as its contents, the <img> in its place. Styles still inherit through it, so
	   it passes on the ratio, fit and focus an <img> asks its parent for with \`inherit\` (a theme's image that takes
	   them from the box around it), which would otherwise read the <picture>'s own: no ratio, and stretched. */
	picture${framing ? ':not(.so-img-mask)' : ''} {
		display: contents;
		aspect-ratio: inherit;
		object-fit: inherit;
		object-position: inherit;
	}
	/* With the <picture> laid out as its contents, its <source> elements would each be an item of a flex or grid
	   parent, taking a gap of their own above the picture. They are never drawn, so they take no place either. */
	source {
		display: none;
	}${
    framing
      ? `
	/* A picture ${entrances ? 'entering' : parallax ? 'drifting as the page scrolls' : 'zooming on hover'} sits in its frame, which is the image to the page: it takes the image's place, size and
	   styles, and clips the <picture>, which fills it and clips the <img>, which fills that in turn (stretched to a
	   frame whose height is capped too) and keeps its fit and focus. Any style of the image's beats these. */
	:global(:where(.so-img-frame)) {
		display: flex;
		max-width: 100%;
		min-height: 0;
		overflow: clip;
	}
	:global(.so-img-frame > picture) {
		display: flex;
		flex: 1 1 auto;
		align-self: stretch;
		width: 100%;
		min-width: 0;
		min-height: 0;
		overflow: clip;
		object-fit: inherit;
		object-position: inherit;
	}
	:global(.so-img-frame > picture > img) {
		flex: 1 1 auto;
		align-self: stretch;
		width: 100%;
		min-width: 0;
		height: auto;
		max-width: none;
		object-fit: inherit;
		object-position: inherit;
	}`
      : ''
  }
</style>
`;
}

/** The Image helper of a site without entrances. */
export const IMAGE_SVELTE = imageSvelte();

/**
 * The Action helper: what clicking a container does (`ElementNode.action`). One link wraps the whole container, which
 * keeps its own tag, so a gallery's figure keeps its caption. The full-size image opens in a native modal dialog.
 */
export const ACTION_SVELTE = `<script>
	/**
	 * What clicking a container does (\`mode\`): follow its link ("link"), or open its image full size ("image").
	 * One link wraps the whole container, which keeps its own tag; with nowhere to go it renders alone.
	 *
	 * The full-size image opens in a modal viewer that loads the file only then. It shows the image's alternative
	 * text and the container's caption, and closes with Escape, its Close button or a click beside the image, giving
	 * focus back to the link that opened it. The arrow keys, or its Previous and Next buttons, move through the images
	 * of the same \`group\` (one gallery) in page order. Without JavaScript the link opens the full-size file itself.
	 */
	import { asset, resolve } from '$app/paths';
	import { beforeNavigate } from '$app/navigation';
	import { fill, visitorText } from './visitor-text.js';
	let { mode = 'none', link = null, image = null, group = '', children } = $props();
	// The viewer's own words, in the language of the page.
	const text = visitorText();
	const local = (path) => (path.startsWith('/') && !path.startsWith('//') ? asset(path.slice(1)) : path);
	const safe = $derived(typeof link?.href === 'string' && /^(https?:|mailto:|tel:|#|\\/)/i.test(link.href) ? link.href : null);
	const href = $derived(mode === 'link' && safe ? (safe.startsWith('/') && !safe.startsWith('//') ? resolve(safe) : safe) : null);
	// A new tab's security tokens, then what the author said about the site, each once: a link given a new tab by
	// code ({ ...link, newTab: true }) still gets them.
	const rel = $derived([...new Set([...(link?.newTab ? ['noopener', 'noreferrer'] : []), ...(typeof link?.rel === 'string' ? link.rel.split(/\\s+/) : [])].filter(Boolean))].join(' ') || undefined);
	const full = $derived(mode === 'image' && typeof image?.src === 'string' && image.src ? local(image.src) : null);
	// The words the opened image is known by, as its thumbnail says them: none for a decorative one.
	const alt = $derived(image?.decorative ? '' : String(image?.alt ?? '').trim() || String(image?.fallbackAlt ?? '').trim());
	// The images that move together (one gallery), by what the generator names them with.
	const key = $derived(typeof group === 'string' ? group : JSON.stringify(group ?? []));

	let anchor = $state();
	let dialog = $state();
	let caption = $state();
	// Whether the caption needs its own scrolling area: Safari and other WebKit browsers leave such an area out of the
	// Tab order, so it becomes a stop (and the arrow, Page and End keys scroll it) only then. Otherwise it is -1, not
	// left off: a caption holding focus when it stops scrolling would drop focus out of the viewer, arrow keys and all.
	let captionScrolls = $state(false);
	let slides = $state([]);
	let index = $state(0);
	// The link that opened the viewer, which gets focus back however far the visitor moves through the group.
	let opener = null;
	const current = $derived(slides[index]);

	/** What the viewer shows for one image link: its full-size file, the image's alternative text and the caption. */
	function slide(a) {
		const caption = a.querySelector('figcaption');
		return {
			src: a.getAttribute('href'),
			alt: a.dataset.alt ?? '',
			caption: caption?.textContent?.trim() ?? '',
			width: Number(a.dataset.width) || undefined,
			height: Number(a.dataset.height) || undefined
		};
	}

	function open(event) {
		// A click something else has handled (the editor selecting it), or one asking for a new tab or window, is left alone.
		if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
		event.preventDefault();
		opener = anchor;
		const links = [...document.querySelectorAll('a[data-viewer-group]')].filter((a) => a.dataset.viewerGroup === key && (a === anchor || a.getClientRects().length > 0));
		slides = links.map(slide);
		index = Math.max(0, links.indexOf(anchor));
	}

	$effect(() => {
		if (!dialog || dialog.open) return;
		dialog.showModal();
		dialog.querySelector('.so-viewer__close')?.focus();
	});

	// Each photo starts with its own caption at the top, however far the visitor read the last one: the caption stays
	// the same element as the photo changes (and keeps focus), so its scroll would otherwise carry over.
	$effect(() => {
		if (current && caption) caption.scrollTop = 0;
	});

	$effect(() => {
		if (!current || !caption) {
			captionScrolls = false;
			return;
		}
		const measure = () => {
			captionScrolls = caption.scrollHeight > caption.clientHeight;
		};
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(caption);
		return () => observer.disconnect();
	});

	// A viewer whose photo stops showing (a gallery hidden at the new screen width) would be an invisible modal: it closes.
	$effect(() => {
		if (!current) return;
		const check = () => {
			if (opener && !opener.getClientRects().length) close(false);
		};
		window.addEventListener('resize', check);
		return () => window.removeEventListener('resize', check);
	});

	function close(restore = true) {
		if (!slides.length) return;
		const back = opener;
		opener = null;
		slides = [];
		if (dialog?.open) dialog.close();
		// Focus goes back only while the visitor is on this page, never pulled from wherever they went.
		if (restore && back?.isConnected && document.hasFocus()) back.focus();
	}

	function go(step) {
		// A focused caption goes away with a photo that has none: focus moves to Close first, so the arrow keys keep working.
		if (caption && document.activeElement === caption && !slides[(index + step + slides.length) % slides.length].caption) dialog?.querySelector('.so-viewer__close')?.focus();
		index = (index + step + slides.length) % slides.length;
	}

	function keydown(event) {
		if (slides.length < 2 || event.altKey || event.ctrlKey || event.metaKey || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;
		event.preventDefault();
		// The arrow pointing back the way the text runs goes back: the right arrow on a right-to-left page.
		const back = getComputedStyle(dialog).direction === 'rtl' ? 'ArrowRight' : 'ArrowLeft';
		go(event.key === back ? -1 : 1);
	}

	function backdrop(event) {
		if (!(event.target instanceof Element) || !event.target.closest('img, figcaption, button')) close();
	}

	// Leaving the page (or the header or footer staying while the page changes) closes the viewer, without taking focus back.
	beforeNavigate(() => close(false));
</script>

{#if full}
	<a
		bind:this={anchor}
		href={full}
		class="so-card-link so-action so-action--image"
		aria-haspopup="dialog"
		data-viewer-group={key}
		data-alt={alt}
		data-width={image?.width}
		data-height={image?.height}
		data-sveltekit-reload
		onclick={open}>{@render children?.()}<span class="so-visually-hidden">{text().imageOpen}</span></a
	>
	{#if current}
		<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
		<dialog
			bind:this={dialog}
			class="so-viewer"
			aria-label={current.caption || current.alt || text().imageDialog}
			onclose={() => close()}
			onkeydown={keydown}
			onclick={backdrop}
		>
			<button type="button" class="so-viewer__close" onclick={() => close()}>
				<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12" /></svg>
				<span class="so-visually-hidden">{text().imageClose}</span>
			</button>
			<figure class="so-viewer__figure">
				<img class="so-viewer__img" src={current.src} alt={current.alt} width={current.width} height={current.height} decoding="async" />
				{#if current.caption}<!-- svelte-ignore a11y_no_noninteractive_tabindex --><figcaption bind:this={caption} class="so-viewer__caption" tabindex={captionScrolls ? 0 : -1}>{current.caption}</figcaption>{/if}
			</figure>
			{#if slides.length > 1}
				<div class="so-viewer__nav">
					<button type="button" class="so-viewer__step" onclick={() => go(-1)}>
						<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 18-6-6 6-6" /></svg>
						<span class="so-visually-hidden">{text().imagePrevious}</span>
					</button>
					<p class="so-viewer__count" aria-live="polite">{fill(text().imageCount, { index: index + 1, count: slides.length })}</p>
					<button type="button" class="so-viewer__step" onclick={() => go(1)}>
						<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 18 6-6-6-6" /></svg>
						<span class="so-visually-hidden">{text().imageNext}</span>
					</button>
				</div>
			{/if}
		</dialog>
	{/if}
{:else if href}
	<a
		{href}
		class="so-card-link so-action"
		target={link?.newTab ? '_blank' : undefined}
		{rel}
		data-siteorigin-event={typeof link?.event === 'string' ? link.event : undefined}>{@render children?.()}</a
	>
{:else}
	{@render children?.()}
{/if}

<style>
	/* The link is pressed through the container it wraps, never around it: a container set to let the pointer through
	   (Pointer events: None, a switched-off card) lets it through the link too. The container takes the pointer at no
	   weight, so its own rules decide. */
	.so-action {
		pointer-events: none;
	}
	:global(:where(.so-action) > *) {
		pointer-events: auto;
	}
</style>
`;

/**
 * The shared header or footer on a page in another language than the one it is written in: the site's own, on a page
 * in a language with no version of its own (shared/shell-languages.ts). It says its language and direction, so its
 * text runs and is read as written, while the page around it keeps the page's; with neither, it says nothing. It
 * makes no box of its own, so the header and footer lay out as they would without it. The site's wording inside it,
 * in the page's language, says so itself (visitor-text.js speakAround).
 */
export const SHELL_LANGUAGE_SVELTE = `<script>
	import { speakAround } from './visitor-text.js';

	let { lang, dir, children } = $props();
	speakAround(() => lang);
</script>

<div class="so-shell-language" style="display: contents" {lang} {dir}>
	{@render children()}
</div>
`;

export const RICHTEXT_SVELTE = `<script>
	/**
	 * Renders structured rich text as plain semantic HTML: paragraphs, headings, quotes and lists of text spans, and in
	 * an article, pictures with their captions, code (within a line and in blocks of its own), tables, horizontal rules
	 * and lists inside list items (each a list block one level deeper, which is drawn inside the item before it).
	 * Text is always escaped; HTML is never interpreted, and a line feed in a span is a line break (<br>) inside its
	 * block. A block ending with a break gets one more <br>, as a browser needs to show the empty line after it. \`paragraphs\` and \`list\` are the older form, which code components written against it still pass:
	 * strings with inline **strong** and *emphasis*. With \`list\` the root is the list itself, as it always was, so
	 * their selectors (\`.x > li\`) keep matching.
	 */
	import SoLink from './Link.svelte';
	import SoImage from './Image.svelte';
	let { value = undefined, paragraphs = undefined, list = '', class: className = '', ...rest } = $props();

	function segments(text) {
		const out = [];
		const re = /(\\*\\*[^*]+\\*\\*|\\*[^*]+\\*)/g;
		let last = 0;
		let m;
		while ((m = re.exec(text))) {
			if (m.index > last) out.push({ text: text.slice(last, m.index) });
			const token = m[0];
			if (token.startsWith('**')) out.push({ text: token.slice(2, -2), strong: true });
			else out.push({ text: token.slice(1, -1), em: true });
			last = m.index + token.length;
		}
		if (last < text.length) out.push({ text: text.slice(last) });
		return out;
	}
	const entries = (input) => (Array.isArray(input) ? input : input == null ? [] : [String(input)]);
	function toBlocks(input) {
		return entries(input).map((entry) => (typeof entry === 'string' ? { type: 'p', spans: segments(entry) } : entry));
	}
	/**
	 * The older list form's items: one per paragraph, and the items of a list of the same kind. Null when the text
	 * holds anything else (a heading, a quote, another kind of list), which then shows as written.
	 */
	function toItems(input, kind) {
		const out = [];
		for (const entry of entries(input)) {
			if (typeof entry === 'string') out.push(segments(entry));
			else if (entry?.type === 'p' && Array.isArray(entry.spans)) out.push(entry.spans);
			else if (entry?.type === kind && Array.isArray(entry.items) && !entry.depth) out.push(...entry.items);
			else return null;
		}
		return out;
	}
	/**
	 * Blocks with each run of list blocks drawn as one tree: a list one level deeper belongs to the last item of the list
	 * above it, and the items after it at that level go on in the same list.
	 */
	function nest(input) {
		const out = [];
		let stack = [];
		for (const b of input) {
			if (!b || !Array.isArray(b.items)) {
				stack = [];
				out.push(b);
				continue;
			}
			const depth = Math.max(0, Math.min(Number(b.depth) || 0, stack.length));
			stack = stack.slice(0, depth + 1);
			let node = stack[depth];
			// A numbered list that says where it begins is a list of its own.
			if (!node || node.type !== b.type || b.start !== undefined) {
				node = { type: b.type, items: [], start: b.start };
				if (depth === 0) out.push({ type: 'list', list: node });
				else {
					const above = stack[depth - 1];
					if (!above.items.length) above.items.push({ spans: [], children: [] });
					above.items[above.items.length - 1].children.push(node);
				}
				stack[depth] = node;
			}
			for (const it of b.items) node.items.push({ spans: it, children: [] });
		}
		return out;
	}
	/** Neighbouring spans with the same link are one link, however they are marked. */
	function linkRuns(spans) {
		const out = [];
		for (const s of spans ?? []) {
			const last = out.at(-1);
			if (last?.link && s.link && JSON.stringify(last.link) === JSON.stringify(s.link)) last.spans.push(s);
			else out.push({ link: s.link, spans: [s] });
		}
		return out;
	}
	const items = $derived(list ? toItems(value ?? paragraphs, list === 'check' ? 'check' : 'ul') : null);
	const blocks = $derived(items ? [] : nest(toBlocks(value ?? paragraphs)));
	const LIST_CLASS = { ul: 'so-rich--bullet', check: 'so-rich--check', ol: 'so-rich--number' };
	// A clock range in the text ("16:30–17:30", in any digits, a word written onto it or not) reads from its start time
	// whichever way the page runs: in right-to-left prose the Unicode bidi rules would otherwise show its end time first.
	const CLOCK_RANGE = /(?<![\\p{N}:])(\\p{Nd}{1,2}:\\p{Nd}{2}[ \\t\\u00a0\\u202f]*[–—-][ \\t\\u00a0\\u202f]*\\p{Nd}{1,2}:\\p{Nd}{2})(?![\\p{N}:])/u;
</script>

{#snippet prose(copy)}{#if CLOCK_RANGE.test(copy)}{#each copy.split(CLOCK_RANGE) as part, i (i)}{#if i % 2}<bdo dir="ltr">{part}</bdo>{:else}{part}{/if}{/each}{:else}{copy}{/if}{/snippet}
{#snippet lines(text)}{#each String(text ?? '').split('\\n') as line, k (k)}{#if k}<br />{/if}{@render prose(line)}{/each}{/snippet}
{#snippet code(s)}{#if s.code}<code>{@render lines(s.text)}</code>{:else}{@render lines(s.text)}{/if}{/snippet}
{#snippet marked(s)}{#if s.strong && s.em}<strong><em>{@render code(s)}</em></strong>{:else if s.strong}<strong>{@render code(s)}</strong>{:else if s.em}<em>{@render code(s)}</em>{:else}{@render code(s)}{/if}{/snippet}
{#snippet tree(node)}{#if node.type === 'ol'}<ol class={LIST_CLASS.ol} start={node.start}>{#each node.items as item, j (j)}<li>{@render inline(item.spans)}{#each item.children as child, k (k)}{@render tree(child)}{/each}</li>{/each}</ol>{:else}<ul class={LIST_CLASS[node.type]}>{#each node.items as item, j (j)}<li>{@render inline(item.spans)}{#each item.children as child, k (k)}{@render tree(child)}{/each}</li>{/each}</ul>{/if}{/snippet}
{#snippet words(run)}{#each run as s, j (j)}{#if s.id}<span id={s.id}>{@render marked(s)}</span>{:else}{@render marked(s)}{/if}{/each}{/snippet}
{#snippet inline(spans)}{#each linkRuns(spans) as r, i (i)}{#if r.link}<SoLink link={r.link} appearance="link">{@render words(r.spans)}</SoLink>{:else}{@render words(r.spans)}{/if}{/each}{#if String(spans?.at(-1)?.text ?? '').endsWith('\\n')}<br />{/if}{/snippet}

{#if items}
	<ul class={['so-rich', 'so-rich--' + list, className]} {...rest}>
		{#each items as item, i (i)}<li>{@render inline(item)}</li>{/each}
	</ul>
{:else}
	<div class={['so-rich', className]} {...rest}>
		{#each blocks as block, i (i)}
			{#if block.type === 'list'}
				{@render tree(block.list)}
			{:else if block.type === 'image'}
				<figure class="so-rich__figure">
					<SoImage image={block.image} sizes="(min-width: 48rem) 42rem, 100vw" />
					{#if block.caption}<figcaption>{block.caption}</figcaption>{/if}
				</figure>
			{:else if block.type === 'h2'}
				<!-- A heading's own ID (#6258), which links to that part of the page name. -->
				<h2 id={block.id}>{@render inline(block.spans)}</h2>
			{:else if block.type === 'h3'}
				<h3 id={block.id}>{@render inline(block.spans)}</h3>
			{:else if block.type === 'h4'}
				<h4 id={block.id}>{@render inline(block.spans)}</h4>
			{:else if block.type === 'h5'}
				<h5>{@render inline(block.spans)}</h5>
			{:else if block.type === 'blockquote'}
				<blockquote>{@render inline(block.spans)}</blockquote>
			{:else if block.type === 'pre'}
				<pre class="so-rich__code"><code class={block.lang ? \`language-\${block.lang}\` : undefined}>{block.spans.map((s) => s.text).join('')}</code></pre>
			{:else if block.type === 'hr'}
				<hr />
			{:else if block.type === 'table'}
				<div class="so-rich__table">
					<table>
						{#if block.head && block.rows.length}
							<thead><tr>{#each block.rows[0] as cell, c (c)}<th scope="col">{@render inline(cell)}</th>{/each}</tr></thead>
						{/if}
						<tbody>
							{#each block.head ? block.rows.slice(1) : block.rows as row, r (r)}
								<tr>{#each row as cell, c (c)}<td>{@render inline(cell)}</td>{/each}</tr>
							{/each}
						</tbody>
					</table>
				</div>
			{:else}
				<p>{@render inline(block.spans)}</p>
			{/if}
		{/each}
	</div>
{/if}

<style>
	/* A wide table or a long line of code scrolls in its own box, wherever the text is, and never widens the page. */
	:global(.so-rich__table),
	:global(.so-rich__code) {
		max-inline-size: 100%;
		overflow-x: auto;
	}
</style>
`;

export function iconSvelte(): string {
  return `<script>
	import { ASSET_ICONS, ICONS } from './icons.js';
	/**
	 * Inline SVG icon from the bundled icon set, or a single-color SVG from the site's own files ("asset:…"), drawn as a
	 * mask in the current text color so it takes the color of the text around it, whatever its own proportions.
	 */
	let { name = '', class: className = '', label = '', ...rest } = $props();
	const mask = $derived(typeof name === 'string' && Object.hasOwn(ASSET_ICONS, name) ? ASSET_ICONS[name] : '');
	const nodes = $derived(ICONS[name] ?? ICONS['sparkles'] ?? []);
</script>

{#if mask}
	<span
		class={['so-icon', 'so-icon--mask', className]}
		role={label ? 'img' : undefined}
		aria-label={label || undefined}
		aria-hidden={label ? undefined : 'true'}
		{...rest}
		><span
			class="so-icon__mask"
			style:-webkit-mask-image={'url(' + JSON.stringify(mask) + ')'}
			style:mask-image={'url(' + JSON.stringify(mask) + ')'}
		></span></span
	>
{:else}
<svg
	viewBox="0 0 24 24"
	fill="none"
	stroke="currentColor"
	stroke-width="1.75"
	stroke-linecap="round"
	stroke-linejoin="round"
	class={['so-icon', className]}
	role={label ? 'img' : undefined}
	aria-label={label || undefined}
	aria-hidden={label ? undefined : 'true'}
	{...rest}
>
	{#each nodes as [tag, attrs], i (i)}
		{#if tag === 'path'}<path {...attrs} />{:else if tag === 'circle'}<circle {...attrs} />{:else if tag === 'rect'}<rect
				{...attrs}
			/>{:else if tag === 'line'}<line {...attrs} />{:else if tag === 'polyline'}<polyline
				{...attrs}
			/>{:else if tag === 'polygon'}<polygon {...attrs} />{:else if tag === 'ellipse'}<ellipse
				{...attrs}
			/>{/if}
	{/each}
</svg>
{/if}

<style>
	/*
	 * A box the size an inline SVG icon has (1em square, unless the theme or design sizes it), keeping the background a
	 * design gives the icon, with the file's shape inside it filled in the text color. The file's address is set on
	 * the element itself, so a relative one is the page's.
	 */
	:where(.so-icon--mask) {
		display: inline-block;
		width: 1em;
		height: 1em;
	}
	.so-icon__mask {
		display: block;
		width: 100%;
		height: 100%;
		background-color: currentColor;
		-webkit-mask-position: center;
		mask-position: center;
		-webkit-mask-size: contain;
		mask-size: contain;
		-webkit-mask-repeat: no-repeat;
		mask-repeat: no-repeat;
	}
</style>
`;
}

/** Licence notice carried with the icon data into every project. */
export const ICON_NOTICE = `/*
 * Icon data from Lucide (https://lucide.dev). ISC License. Copyright (c) Lucide Icons and Contributors.
 * Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby
 * granted, provided that the above copyright notice and this permission notice appear in all copies.
 * Some icons are derived from Feather (https://feathericons.com). MIT License. Copyright (c) 2013-present Cole Bemis.
 * Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
 * documentation files (the "Software"), to deal in the Software without restriction, subject to the condition that
 * the above copyright notice and this permission notice shall be included in all copies or substantial portions.
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND.
 * Brand marks from Simple Icons (https://simpleicons.org), CC0 1.0; the names and logos are their owners' trademarks.
 */`;

/**
 * The library SVGs (#2112) a project shows as icons, by their `asset:<id>` value: any such string in its pages, shell,
 * collection layouts, collection entries and component definitions, and quoted in code components' source. A draft
 * page left out of a published copy (publishedState) takes its own with it. Listing one names no file the website
 * ships: the export ships an SVG only with a page or component the website reaches that shows it (main/export.ts).
 */
export function usedAssetIcons(state: ProjectState): string[] {
  const found = new Set<string>();
  const visit = (v: unknown) => {
    if (typeof v === 'string') {
      if (parseAssetIcon(v) !== undefined) found.add(v);
    } else if (Array.isArray(v)) v.forEach(visit);
    else if (v && typeof v === 'object') Object.values(v).forEach(visit);
  };
  for (const page of Object.values(state.pages)) visit(page);
  visit(state.site.shell);
  for (const c of Object.values(state.collections ?? {})) {
    visit(c?.settings?.template);
    visit(c?.settings?.archiveTemplate);
    // An entry's own values, and its fields' defaults, may be passed on to an icon.
    visit(c?.settings?.fields);
    visit(c?.entries);
  }
  for (const def of Object.values(state.components)) {
    if (def.kind === 'code')
      for (const m of (def.source ?? '').matchAll(/['"`](asset:[A-Za-z0-9][A-Za-z0-9_-]{0,60})['"`]/g)) found.add(m[1]);
    visit(def.properties);
    visit(def.tree);
  }
  return [...found].sort();
}

/** The icon used when a name is unknown; always included. */
export const FALLBACK_ICON = 'sparkles';

/**
 * Icon names a project can show: any string in its pages, shell, collection layouts and component definitions that
 * names a bundled icon, plus quoted names in code component source. Over-inclusion is harmless; omission is not.
 */
export function usedIcons(state: ProjectState): string[] {
  const found = new Set<string>([FALLBACK_ICON]);
  const add = (names: readonly string[]) => {
    for (const n of names) found.add(n);
  };
  // Each document's names on their own: one frozen through is looked through once, for as long as it is that object.
  const names = (v: unknown) => (v && typeof v === 'object' ? ofFrozen(iconsIn, v, iconNames) : iconNames(v));
  for (const page of Object.values(state.pages)) add(names(page));
  add(names(state.site.shell));
  // Each collection's layout shows on every entry's page.
  for (const c of Object.values(state.collections ?? {})) add(names(c?.settings?.template));
  for (const c of Object.values(state.collections ?? {})) add(names(c?.settings?.archiveTemplate));
  // An icon a layout reads from an entry (a choice's value, a list field's cell): its fields' choices, and each entry's values.
  for (const c of Object.values(state.collections ?? {})) {
    add(names(c?.settings?.fields));
    for (const e of Object.values(c?.entries ?? {})) add(names(e?.values));
  }
  for (const def of Object.values(state.components)) add(ofFrozen(iconsOfDefinition, def, definitionIconNames));
  return Object.keys(ICONS).filter((n) => found.has(n));
}

/** The bundled icons any string in `v` names, at any depth. */
function iconNames(v: unknown): string[] {
  const found = new Set<string>();
  const visit = (v: unknown) => {
    if (typeof v === 'string') {
      if (Object.hasOwn(ICONS, v)) found.add(v);
    } else if (Array.isArray(v)) v.forEach(visit);
    else if (v && typeof v === 'object') Object.values(v).forEach(visit);
  };
  visit(v);
  return [...found];
}

/** The icons a component definition names: in its properties and design, and quoted in a code component's source. */
function definitionIconNames(def: ComponentDefinition): string[] {
  const found = new Set<string>();
  if (def.kind === 'code') {
    for (const m of (def.source ?? '').matchAll(/['"`]([a-z0-9-]+)['"`]/g)) if (Object.hasOwn(ICONS, m[1])) found.add(m[1]);
  }
  for (const n of iconNames(def.properties)) found.add(n);
  for (const n of iconNames(def.tree)) found.add(n);
  return [...found];
}

const iconsIn = new WeakMap<object, string[]>();
const iconsOfDefinition = new WeakMap<ComponentDefinition, string[]>();

/**
 * Icon data for the icons the project uses, and any named in `alsoShown` (values shown outside the project's
 * documents, such as an isolated preview's sample properties).
 */
export function iconsJs(state: ProjectState, alsoShown?: unknown): string {
  // Any string in any document may name an icon: a file that depends on the answer, not on every document.
  // Its reads are every document whole, so it is looked for every state (each frozen document once, usedIcons).
  let names = derived(state, 'icons', usedIcons, { opaque: true });
  if (alsoShown !== undefined) {
    const more = new Set(names);
    const visit = (v: unknown) => {
      if (typeof v === 'string') {
        if (Object.hasOwn(ICONS, v)) more.add(v);
      } else if (Array.isArray(v)) v.forEach(visit);
      else if (v && typeof v === 'object') Object.values(v).forEach(visit);
    };
    visit(alsoShown);
    names = Object.keys(ICONS).filter((n) => more.has(n));
  }
  const used = Object.fromEntries(names.map((n) => [n, ICONS[n]]));
  // Library SVGs: each one's address in the site, under its base path. Worked out as a page renders (asset() is relative
  // to the page on the server), never once when the module loads. Only an SVG still in the library and fit to be an
  // icon is listed; any other value shows the default icon.
  let tokens = derived(state, 'assetIcons', usedAssetIcons, { opaque: true });
  if (alsoShown !== undefined) {
    const more = new Set(tokens);
    const visit = (v: unknown) => {
      if (typeof v === 'string') {
        if (parseAssetIcon(v) !== undefined) more.add(v);
      } else if (Array.isArray(v)) v.forEach(visit);
      else if (v && typeof v === 'object') Object.values(v).forEach(visit);
    };
    visit(alsoShown);
    tokens = [...more].sort();
  }
  const files = tokens.flatMap((t) => {
    const a = resolveAssetIcon(state.assets.assets, t);
    return a ? [`\tget ${JSON.stringify(t)}() {\n\t\treturn asset(${JSON.stringify(assetIconPath(a).slice(1))});\n\t}`] : [];
  });
  const assetIcons = files.length ? `{\n${files.join(',\n')}\n}` : '{}';
  return `${ICON_NOTICE}\n${files.length ? "import { asset } from '$app/paths';\n" : ''}export const ICONS = ${JSON.stringify(used)};\nexport const ASSET_ICONS = ${assetIcons};\n`;
}

export const UTIL_JS = `/** Returns whether a resolved value should be shown. Text of only spaces counts as empty. */
/** Whether a value is a calendar date written YYYY-MM-DD, or one with a time written YYYY-MM-DDTHH:MM, as a <time> element's datetime states one. */
export function isDate(value) {
	if (typeof value !== 'string' || !/^\\d{4}-\\d{2}-\\d{2}(T([01]\\d|2[0-3]):[0-5]\\d)?$/.test(value)) return false;
	const [y, m, d] = value.slice(0, 10).split('-').map(Number);
	const t = new Date(0);
	t.setUTCFullYear(y, m - 1, d);
	return y > 0 && t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

export function has(value) {
	if (typeof value === 'string') return value.trim().length > 0;
	if (Array.isArray(value)) return value.length > 0;
	if (value && typeof value === 'object') {
		if ('href' in value) return !!value.href;
		if ('src' in value) return !!value.src;
		return true;
	}
	return !!value;
}

/**
 * An image shown as a thumbnail that opens full size: only its smaller copies, in each of its formats, so the
 * full-size file loads when it is opened. An image without smaller copies in its own format is its own thumbnail.
 */
export function thumbnail(image) {
	if (!image?.src || !image.srcset) return image;
	// Candidates narrower than the full-size picture; the original, and a WebP or AVIF copy at its width, are left out.
	const smaller = (set) =>
		set
			.split(', ')
			.map((candidate) => candidate.split(' '))
			.filter(([path, width]) => path !== image.src && !(parseInt(width, 10) >= image.width));
	const own = smaller(image.srcset);
	if (!own.length) return image;
	const largest = own.reduce((a, b) => (parseInt(b[1], 10) > parseInt(a[1], 10) ? b : a));
	const thumb = { ...image, src: largest[0], srcset: own.map((c) => c.join(' ')).join(', ') };
	if (Array.isArray(image.sources)) {
		const sources = image.sources
			.map((s) => ({ ...s, srcset: typeof s?.srcset === 'string' ? smaller(s.srcset).map((c) => c.join(' ')).join(', ') : '' }))
			.filter((s) => s.srcset);
		if (sources.length) thumb.sources = sources;
		else delete thumb.sources;
	}
	return thumb;
}

/**
 * The option a step button moves a choice to: the next (\`by\` 1) or previous (-1) of \`options\`, staying at the last or
 * first unless \`wrap\` goes round to the other end. A value that is none of them starts again at the first.
 */
export function stepState(options, value, by, wrap) {
	const at = options.indexOf(value);
	if (at < 0) return options[0];
	const to = at + by;
	return options[wrap ? (to + options.length) % options.length : Math.min(Math.max(to, 0), options.length - 1)];
}

/**
 * A list item's ID as part of an element ID: letters, digits and hyphens as they are, every other UTF-16 unit as \`_\`
 * and four hex digits, so two items never share one, none holds a space, and no ID (a lone surrogate) can throw.
 */
export function itemKey(id) {
	return String(id).replace(/[^A-Za-z0-9-]/g, (c) => '_' + c.charCodeAt(0).toString(16).padStart(4, '0'));
}

/**
 * The ID of a list's active item (a component's item state): the one a visitor \`chosen\` while the list still has it,
 * else the one at position \`start\` (the last when the list is shorter), or null for an empty list. A chosen item
 * stays active while others are added, moved or removed around it.
 */
export function activeItem(items, chosen, start) {
	const list = Array.isArray(items) ? items : [];
	if (chosen != null && list.some((item) => item?.id === chosen)) return chosen;
	return list.length ? (list[Math.min(start, list.length - 1)]?.id ?? null) : null;
}

/**
 * The ID of the item a step button makes active: the next (\`by\` 1) or previous (-1) after \`active\`, staying at the last
 * or first unless \`wrap\` goes round to the other end. An item the list does not have starts again at the first.
 */
export function stepItem(items, active, by, wrap) {
	const list = Array.isArray(items) ? items : [];
	if (!list.length) return null;
	const at = list.findIndex((item) => item?.id === active);
	if (at < 0) return list[0]?.id ?? null;
	const to = at + by;
	return list[wrap ? (to + list.length) % list.length : Math.min(Math.max(to, 0), list.length - 1)]?.id ?? null;
}

/**
 * Moves through a tab list from the keyboard, as a tab's keydown handler: Left and Right go to the previous and next
 * tab (the other way round in right-to-left text), round from one end to the other, and Home and End to the first and
 * last. The tab moved to takes the focus and is chosen, as clicking it would choose it. Other keys are left alone.
 */
export function tabKey(event) {
	if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
	const tab = event.currentTarget;
	// A tab the layout hides (at this screen size) is passed over.
	const tabs = Array.from(tab.parentElement?.children ?? []).filter((t) => t.getAttribute('role') === 'tab' && t.getClientRects().length > 0);
	const at = tabs.indexOf(tab);
	const back = getComputedStyle(tab).direction === 'rtl' ? 'ArrowRight' : 'ArrowLeft';
	const forward = back === 'ArrowLeft' ? 'ArrowRight' : 'ArrowLeft';
	const to = { Home: 0, End: tabs.length - 1, [back]: at - 1, [forward]: at + 1 }[event.key];
	if (at < 0 || to === undefined) return;
	event.preventDefault();
	const next = tabs[(to + tabs.length) % tabs.length];
	next.focus();
	next.click();
}

/**
 * Opens a component's dialog or drawer (a native <dialog> its UI state opens) as a modal while \`open\`, which makes the
 * rest of the page inert and keeps the focus inside it, and closes it otherwise. A modal nobody can see would leave the
 * page unusable: one whose placement is not on screen (inside a tab panel not chosen) opens once it shows, and one that
 * cannot be seen (its own styles hide it, or make it transparent, at this screen width) closes, which its close
 * handler turns into the state closing. Printing hides it on purpose and changes neither. It opens once per call, so a close of its own (a form
 * that closes it) is never undone. Returns what stops the watching, for the effect that calls it.
 */
export function overlayOpen(dialog, open) {
	if (!dialog?.isConnected) return;
	if (!open) {
		if (dialog.open) dialog.close();
		return;
	}
	const print = matchMedia('print');
	// Already open (the state changed and changed back): this call watches it, and has nothing to open.
	let opened = dialog.open;
	let place = null;
	const watch = new ResizeObserver(() => check());
	if (opened) watch.observe(dialog);
	const check = () => {
		if (!dialog.isConnected || print.matches) return;
		// The box the placement is in, found again each time: a parent shown as its contents alone, or inline, has none
		// to watch. Its parent is watched too, which changes size when it starts to show.
		let box = dialog.parentElement;
		while (box && ['contents', 'inline'].includes(getComputedStyle(box).display)) box = box.parentElement;
		if (box !== place) {
			watch.disconnect();
			if (dialog.open) watch.observe(dialog);
			for (const el of [box, box?.parentElement]) if (el) watch.observe(el);
			place = box;
		}
		if (!opened && !dialog.open && (!box || box.getClientRects().length > 0)) {
			opened = true;
			watch.observe(dialog);
			dialog.showModal();
		}
		if (opened && dialog.open && !overlayShows(dialog)) dialog.close();
	};
	check();
	addEventListener('resize', check);
	print.addEventListener('change', check);
	return () => {
		watch.disconnect();
		removeEventListener('resize', check);
		print.removeEventListener('change', check);
	};
}

/**
 * Whether an open dialog can be seen: it has a box, and its own styles neither hide it nor make it fully transparent,
 * other than on its way in (a fade from nothing). Its own only: in the top layer, the opacity of the elements around it
 * does not reach it (a section still to enter).
 */
function overlayShows(dialog) {
	const style = getComputedStyle(dialog);
	if (!dialog.getClientRects().length || style.visibility !== 'visible') return false;
	return parseFloat(style.opacity) > 0 || dialog.getAnimations().some((a) => a.playState === 'running');
}

/**
 * What a click on an open dialog or drawer does to it: 'backdrop' for one beside it (on its backdrop), 'link' for one
 * following a link to somewhere else on this page (a menu's jump to a section, or to the top), which leaves it, or
 * null. Either closes it. A click inside it (its padding included), or on a link to a place inside it, leaves it open;
 * a link to another page closes it as the page changes.
 */
export function overlayDismissal(event) {
	const dialog = event.currentTarget;
	if (!dialog.open) return null;
	if (event.target === dialog) {
		const box = dialog.getBoundingClientRect();
		return event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom ? 'backdrop' : null;
	}
	const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
	if (!link || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || (link.target && link.target !== '_self')) return null;
	try {
		const url = new URL(link.href, location.href);
		const at = url.href.indexOf('#');
		if (at < 0 || url.origin !== location.origin || url.pathname !== location.pathname || url.search !== location.search) return null;
		const fragment = decodeURIComponent(url.href.slice(at + 1));
		// An empty fragment, or "top" naming no element, jumps to the top of the page.
		const place = document.getElementById(fragment) ?? (fragment === '' || fragment.toLowerCase() === 'top' ? document.documentElement : null);
		return place && !dialog.contains(place) ? 'link' : null;
	} catch {
		return null;
	}
}

/**
 * Gives the focus back to the button that opened a dialog or drawer once it has closed, while the visitor is still on
 * this page, and returns null: the next opening names its own button. One opened with the page has none.
 */
export function overlayClosed(opener) {
	if (opener?.isConnected && document.hasFocus()) opener.focus();
	return null;
}

/**
 * The category an item names for a list's category filter (RepeatNode.filter), as the key its pill goes by: a choice
 * field's value while it is one of \`options\`, or text by its trimmed, lower-case words, so "Commercial" and
 * " commercial" are one category. '' when it names none.
 */
export function filterKey(value, options) {
	if (options) return typeof value === 'string' && options.some((o) => o.value === value) ? value : '';
	return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

/**
 * The categories a list's items name, each once, as { key, label } for its pills: a choice field's in the order of its
 * \`options\` (those no item names left out), text in the order items first name it, spelt as it is there.
 */
export function filterCategories(rows, field, options) {
	const found = new Map();
	for (const row of rows) {
		const value = row?.[field];
		const key = filterKey(value, options);
		if (key && !found.has(key)) found.set(key, String(value).trim());
	}
	// A value two options share (a hand edit) is one pill, under its first option's label.
	if (options) return options.filter((o, i) => found.has(o.value) && options.findIndex((x) => x.value === o.value) === i).map((o) => ({ key: o.value, label: o.label }));
	return [...found].map(([key, label]) => ({ key, label }));
}

/** Rich text blocks as paragraph strings, for code components written against that older form. */
/**
 * Rich text for code that reads paragraph strings: one string per paragraph or list item, with **bold** and *italic*.
 * Given \`fields\`, the value is a list and only those fields of its items are converted; without them, every field
 * of a list's items is, as code generated before rich text forms were declared expects.
 */
export function richParagraphs(value, fields) {
	if (!Array.isArray(value)) return value;
	const isBlock = (b) => !!b && typeof b === 'object' && (Array.isArray(b.spans) || Array.isArray(b.items) || Array.isArray(b.rows) || b.type === 'image' || b.type === 'hr');
	const line = (spans) => spans.map((s) => (s.strong ? '**' + s.text + '**' : s.em ? '*' + s.text + '*' : s.text)).join('');
	const item = (it) => !!it && typeof it === 'object' && !Array.isArray(it);
	if (Array.isArray(fields)) return value.map((it) => (item(it) ? { ...it, ...Object.fromEntries(fields.filter((f) => Object.hasOwn(it, f)).map((f) => [f, richParagraphs(it[f])])) } : it));
	// A picture between paragraphs (an article's) has no paragraph string of its own.
	if (value.length && value.every(isBlock)) return value.flatMap((b) => (b.items ? b.items.map(line) : b.rows ? b.rows.map((r) => r.map(line).join(' ')) : b.spans ? [line(b.spans)] : []));
	return value.map((it) => (item(it) ? Object.fromEntries(Object.entries(it).map(([k, v]) => [k, richParagraphs(v)])) : it));
}
`;

/**
 * Keeps an unsent message with the history entry it was typed in. The root layout registers it once, so a form's
 * draft is found again by the form's fields and its place on the page, however Svelte orders mounts.
 */
export const DRAFTS_JS = `/**
 * Keeps a message the visitor typed into a form and has not sent with its place in the tab's history, as the
 * browser keeps a form when JavaScript is off: Back brings it back, a new visit to the page starts empty, and a
 * message that was sent never comes back. A form takes part with data-keep-draft on the <form>, data-draft-field
 * naming each answer's control (every radio button of one question, or a checkbox, carries its question's name, and
 * a radio button may name its choice with data-draft-choice), aria-busy="true" from the moment it submits (before
 * anything in its submit handler waits) until the reply, and three signals on the form: a draftsendstart event that
 * bubbles once it has taken the answers and is about to send them (never for a send it refuses), a reset once the
 * message has been sent, and a draftsendfailed event once it could not be. A form shows its own sending state, as though it had sent the message
 * itself, while a draftsendstate event's detail says 'sending', and its ordinary state again once it says 'idle'.
 *
 * A message stays the visitor's until its form resets to say it went, and a form still does that, or says its send
 * failed, after it has left the page. A visitor who follows a link while their message is sending therefore finds
 * it again with Back unless it went. While the send can still answer in this tab, the copy given back shows it
 * sending, and cannot send the message a second time; once it answers, or when the visitor comes back after it has,
 * the entry says how it went, in a note after the form: that it was sent (the form is empty), or that it was not
 * (the answers are back). Once the page has been loaded again, nothing can say how a message on its way went, so the
 * note says only that it may not have been sent. It is the one thing drawn here, in the wording the layout passes
 * in; site.css styles it with rules a theme's own outweigh.
 *
 * SvelteKit's snapshot() holds the drafts, in memory and in the tab's session storage, never in the address or in
 * anything sent to a server. Besides them, the tab keeps only an opaque id for each message it has sent.
 */
import { onMount } from 'svelte';
import { snapshot } from '$app/navigation';
import { page } from '$app/state';

const FORMS = 'form[data-keep-draft]';
const SENT = 'siteorigin-drafts-sent';
// Forms that show the visitor's latest answers since they appeared: typed in, sent from, or given a draft back.
// An older draft never replaces those, so Back between two entries of one page cannot undo typing.
const settled = new WeakSet();
// The message each form holds, as an opaque id, until the form resets to say it went. Every copy of a message, in
// every entry, carries its id, so one that went never comes back.
const messages = new WeakMap();
// Messages on their way, by the form sending them, until the reset or draftsendfailed says how each went.
const sending = new WeakMap();
// The same messages by id, with the answers each went with, while the send can still answer in this tab.
const pending = new Map();
// Messages whose send said it failed after its form had left the page, by id, until they are sent again.
const failed = new Set();
// Copies given back of a message still on its way, which show it sending and cannot send it again.
const locked = new WeakSet();
// The id an entry keeps for a sending form whose answers a script has changed since it sent: a message of its own,
// for as long as it shows other answers than the ones on their way.
const aside = new WeakMap();
// Forms listened to for that reset on the form itself: once a form has left the page, it no longer reaches the document.
const heard = new WeakSet();
// Forms given back a message that left while it was sending, with the answers that message holds. A copy is that
// message only while the form shows exactly those: changed, it is a message of its own, which nothing retires.
const returned = new WeakMap();
// The note after a form that says how the message it was given back went.
const notes = new WeakMap();
// Forms whose note says the message went, with its id: the next Back to the entry says so again, though the form is
// empty. Only the id is kept, never the answers.
const receipts = new WeakMap();
const sent = new Set();
// What the site says, in the language of the page (visitor-text.js).
let wording = () => ({});
// One polite live region for the whole site, there from the start so that what a note says is announced when it is
// set; the note itself is plain text beside the form. It reads out the notes on the page, and is empty once the page goes.
let announcer = null;
// What each form's note says, in the order they were given: a page can give more than one form back at once.
const spoken = new Map();
let speaking = false;

// The theme's marks for a sent message and for one that did not go: a tick, and a circle with an exclamation mark.
const WARNING = '<circle cx="8" cy="8" r="6.25"/><path d="M8 4.75v3.75"/><circle cx="8" cy="11.1" r="0.9" fill="currentColor" stroke="none"/>';
const MARKS = { sent: '<path d="M13.25 4.75 6.5 11.5 2.75 7.75"/>', failed: WARNING, unconfirmed: WARNING };

// A field can shadow a form's own methods (one named "matches"), so the DOM's are called directly.
function call(node, method, ...args) {
	return (node instanceof Document ? Document : Element).prototype[method].call(node, ...args);
}

function newMessage() {
	return Date.now().toString(36) + Math.random().toString(36).slice(2);
}

function sentBefore() {
	try {
		const ids = JSON.parse(sessionStorage.getItem(SENT) ?? '[]');
		return Array.isArray(ids) ? ids : [];
	} catch {
		return [];
	}
}

function wasSent(id) {
	return sent.has(id) || sentBefore().includes(id);
}

function markSent(id) {
	sent.add(id);
	try {
		sessionStorage.setItem(SENT, JSON.stringify([...sentBefore().filter((other) => other !== id), id]));
	} catch {}
}

// The page a snapshot belongs to, the same however the address spells its trailing slash.
function pagePath() {
	return page.url.pathname.replace(/\\/+$/, '') || '/';
}

function answers(form) {
	return [...call(form, 'querySelectorAll', '[data-draft-field]')];
}

// A radio button or checkbox holds its answer in whether it is ticked; its value is fixed by the page.
function checkable(control) {
	return control instanceof HTMLInputElement && (control.type === 'radio' || control.type === 'checkbox');
}

// A dropdown holds its answer in which of its options is picked; each option's value is fixed by the page.
function dropdown(control) {
	return control instanceof HTMLSelectElement;
}

// What a ticked control or a picked option stands for: its choice, which another choice given the same value later
// is not. A dropdown's empty first option stands for no answer.
function choiceOf(control) {
	return control.dataset.draftChoice || control.value;
}

// The choice a dropdown has picked, or '' when it has none.
function picked(control) {
	const option = control.selectedOptions[0];
	return option ? choiceOf(option) : '';
}

// Each answer once, in page order: its name, the kind of control that takes it ('' for text), and the answer, which
// is the text typed in or the choice ticked or picked ('' when none is). A group of checkboxes answers with every
// choice ticked, in page order, one to a line.
function answered(form) {
	const out = new Map();
	for (const control of answers(form)) {
		const field = control.dataset.draftField;
		if (!out.has(field)) out.set(field, { field, kind: checkable(control) ? control.type : dropdown(control) ? 'select' : '', value: '' });
		const answer = out.get(field);
		if (dropdown(control)) answer.value = picked(control);
		else if (!checkable(control)) answer.value = control.value;
		else if (control.checked) answer.value = answer.value && control.type === 'checkbox' ? answer.value + '\\n' + choiceOf(control) : choiceOf(control);
	}
	return [...out.values()];
}

const valuesOf = (form) => JSON.stringify(answered(form).map((a) => [a.field, a.value]));

// Whether a form given back a message still shows exactly that message.
function unchanged(form) {
	const given = returned.get(form);
	return !!given && valuesOf(form) === given.values;
}

// A form given back a message whose answers have since changed holds a message of its own.
function moveOn(form) {
	if (!returned.has(form)) return;
	if (!unchanged(form)) messages.set(form, newMessage());
	returned.delete(form);
	unlock(form);
}

// Has a form show the message it was given back as on its way, or no longer.
function tell(form, state) {
	call(form, 'dispatchEvent', new CustomEvent('draftsendstate', { detail: state }));
}

function lock(form) {
	locked.add(form);
	tell(form, 'sending');
}

function unlock(form) {
	if (locked.delete(form)) tell(form, 'idle');
}

// Every form on the page, known by where it is (the page itself or the header and footer around it), its fields,
// and its place among forms with the same fields there.
function forms() {
	const seen = new Map();
	return [...call(document, 'querySelectorAll', FORMS)].map((form) => {
		// A question that became a checkbox, radio buttons or a dropdown is another form: a typed answer never ticks or
		// picks anything.
		const key = (call(form, 'closest', 'main') ? 'page ' : 'shell ') + answered(form).map((a) => (a.kind ? a.field + ':' + a.kind : a.field)).join(' ');
		const n = seen.get(key) ?? 0;
		seen.set(key, n + 1);
		return { form, key, n };
	});
}

// The name a form goes by (its heading, as aria-labelledby gives it, or its aria-label), to tell two notes apart.
function nameOf(form) {
	const ids = (call(form, 'getAttribute', 'aria-labelledby') ?? '').split(/\\s+/).filter(Boolean);
	const named = ids.map((id) => document.getElementById(id)?.textContent.trim() ?? '').filter(Boolean).join(' ');
	return named || (call(form, 'getAttribute', 'aria-label') ?? '').trim();
}

// Reads out the notes given in this frame together: emptied first and filled a frame later, so the same words said
// again are announced again, and notes ended or left behind before then are never said.
function announce() {
	if (!announcer || speaking) return;
	speaking = true;
	announcer.textContent = '';
	requestAnimationFrame(() => {
		speaking = false;
		if (!announcer) return;
		const all = [...spoken];
		announcer.textContent = all.map(([form, words]) => (all.length > 1 && nameOf(form) ? nameOf(form) + ': ' + words : words)).join(' ');
	});
}

// Says after the form, outside it (it is busy while it sends), how the message it was given back went, and has it
// announced. Politely: the visitor has just arrived, and the page's own announcement comes first.
function note(form, kind, message) {
	unnote(form);
	const words = kind === 'sent' ? wording().formSent : kind === 'failed' ? wording().formFailed : wording().formUnconfirmed;
	if (!words) return;
	const line = document.createElement('p');
	line.className = 'so-draft-note so-draft-note--' + kind;
	line.innerHTML = '<svg class="so-draft-note__mark" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + MARKS[kind] + '</svg>';
	line.appendChild(document.createElement('span')).textContent = words;
	call(form, 'after', line);
	notes.set(form, line);
	if (kind === 'sent') receipts.set(form, message);
	spoken.set(form, words);
	announce();
}

// The note describes what happened before the visitor did anything more; sending or changing an answer ends it, as
// the form's own outcome does.
function unnote(form) {
	if (!notes.has(form)) return;
	notes.get(form).remove();
	notes.delete(form);
	receipts.delete(form);
	// Quietly: what the other notes said still stands.
	spoken.delete(form);
	if (!spoken.size && announcer && !speaking) announcer.textContent = '';
}

// The form says its message went. A copy of it given back to a form on the page since is emptied, and the form says
// it went; one the visitor has changed is a message of its own, and is left as it is.
function delivered(form) {
	const message = sending.get(form);
	if (!message) return;
	sending.delete(form);
	pending.delete(message);
	failed.delete(message);
	messages.delete(form);
	markSent(message);
	for (const { form: other } of forms()) {
		if (returned.get(other)?.message !== message) continue;
		if (!unchanged(other)) {
			moveOn(other);
			continue;
		}
		returned.delete(other);
		messages.delete(other);
		unlock(other);
		// The prototype method, in case a field is named "reset".
		HTMLFormElement.prototype.reset.call(other);
		note(other, 'sent', message);
	}
}

// The form says its message could not be sent. A copy given back that showed it sending is the visitor's again, and
// says so; a form that has left the page leaves the next Back to its entry to say it.
function undelivered(form) {
	const message = sending.get(form);
	if (!message) return;
	sending.delete(form);
	pending.delete(message);
	// Kept even while the form is still on the page: an entry captured before it failed says so when it comes back.
	failed.add(message);
	for (const { form: other } of forms()) {
		if (other === form || returned.get(other)?.message !== message) continue;
		if (!unchanged(other)) {
			moveOn(other);
			continue;
		}
		unlock(other);
		note(other, 'failed');
	}
}

function capture() {
	// What the notes said belongs to the page being left.
	spoken.clear();
	if (announcer) announcer.textContent = '';
	const drafts = [];
	for (const { form, key, n } of forms()) {
		const busy = call(form, 'getAttribute', 'aria-busy') === 'true';
		if (!unchanged(form)) moveOn(form);
		const on = sending.get(form);
		let message = messages.get(form);
		// On its way, from this form or as a copy given back: kept, so Back says how it went.
		let going = locked.has(form);
		if (on && message === on) {
			// A form whose answers have changed since it sent (a script changed them) shows a message of its own.
			if (pending.get(on) === valuesOf(form)) going = true;
			else {
				if (!aside.has(form)) aside.set(form, newMessage());
				message = aside.get(form);
			}
		}
		const values = answered(form).map((a) => [a.field, a.value]);
		if (!going && !values.some(([, value]) => value)) {
			// An empty form that says its message went: the entry keeps saying so, and holds no answers.
			if (receipts.has(form)) drafts.push({ key, n, message: receipts.get(form), values: [], sending: true, receipt: true });
			continue;
		}
		if (!message) messages.set(form, (message = newMessage()));
		// A message on its way, or given back since and still not known to have gone, is kept too: Back says how it went.
		drafts.push(going || (busy && !on) || returned.has(form) ? { key, n, message, values, sending: true } : { key, n, message, values });
	}
	// The page the drafts were typed on: an entry SvelteKit reuses for another page never hands them over.
	return drafts.length ? { path: pagePath(), drafts } : null;
}

function restore(kept) {
	if (!kept || kept.path !== pagePath() || !Array.isArray(kept.drafts)) return;
	for (const { form, key, n } of forms()) {
		const draft = kept.drafts.find((d) => d?.key === key && d.n === n);
		if (!draft || settled.has(form)) continue;
		const left = draft.sending === true;
		if (wasSent(draft.message)) {
			// The visitor left before it went: the empty form is the message gone, and the note says so.
			if (left) {
				settled.add(form);
				note(form, 'sent', draft.message);
			}
			continue;
		}
		// A receipt for a message this tab no longer knows went (its storage was cleared) has nothing to give back.
		if (draft.receipt === true) continue;
		settled.add(form);
		messages.set(form, draft.message);
		// Still on its way, from this entry or (by its id) an older one that held the same message before it was sent.
		const going = pending.get(draft.message);
		const controls = answers(form);
		for (const [field, value] of Array.isArray(draft.values) ? draft.values : []) {
			if (typeof value !== 'string') continue;
			const group = controls.filter((a) => a.dataset.draftField === field);
			// An answer already there, filled in, ticked or picked by the browser or before the page was ready, stays. A
			// choice that is gone from a dropdown picks nothing, even if another choice was given its value since.
			if (group[0] && dropdown(group[0])) {
				const choice = value && !picked(group[0]) ? [...group[0].options].find((o) => o.value && choiceOf(o) === value) : undefined;
				if (choice) choice.selected = true;
			} else if (!group.length || !checkable(group[0])) {
				if (group[0] && !group[0].value) group[0].value = value;
			} else if (value && !group.some((a) => a.checked)) {
				// A radio button takes the one choice; a group of checkboxes ticks each of its choices still offered.
				const chosen = group[0].type === 'checkbox' ? value.split('\\n') : [value];
				for (const choice of chosen) {
					const box = group.find((a) => choiceOf(a) === choice);
					if (box) box.checked = true;
				}
			}
		}
		if (going !== undefined) {
			// The same answers are that message, which shows it sending until it answers. Any others (an answer the form
			// already had, kept over the message's, or an older draft of it) are a message of their own.
			if (valuesOf(form) === going) {
				returned.set(form, { message: draft.message, values: going });
				lock(form);
				continue;
			}
			messages.set(form, newMessage());
		} else if (left) {
			// An answer the form already had, kept over the message's, makes what it shows a message of its own.
			const values = JSON.stringify(draft.values);
			if (valuesOf(form) === values) returned.set(form, { message: draft.message, values });
			else messages.set(form, newMessage());
		}
		if (left) note(form, going === undefined && failed.has(draft.message) ? 'failed' : 'unconfirmed');
	}
}

/** Called once, from the root layout, with the wording of the page the visitor is on (visitor-text.js). */
export function keepDrafts(text) {
	wording = text;
	snapshot({ id: 'siteorigin-drafts', capture, restore });
	onMount(() => {
		const draftForm = (event) => (event.target instanceof Element ? call(event.target, 'closest', FORMS) : null);
		const typed = (event) => {
			const form = draftForm(event);
			if (!form) return;
			settled.add(form);
			unnote(form);
			// A form that let the visitor change a copy shown sending holds a message of its own, free to send.
			if (locked.has(form) && !unchanged(form)) moveOn(form);
		};
		const submitted = (event) => {
			const form = draftForm(event);
			if (!form) return;
			// A copy of a message still on its way never sends it again, whatever asks it to: the form never hears it.
			if (locked.has(form)) {
				event.preventDefault();
				event.stopPropagation();
				return;
			}
			settled.add(form);
			unnote(form);
		};
		// Only a send the form has taken on: one it refuses (its answers are wrong, or it is already sending) never
		// stands for the message.
		const started = (event) => {
			const form = draftForm(event);
			if (!form || locked.has(form)) return;
			// Sending again a message given back, unchanged, keeps its id: whichever send goes, every copy is retired.
			moveOn(form);
			let message = messages.get(form);
			if (!message) messages.set(form, (message = newMessage()));
			sending.set(form, message);
			pending.set(message, valuesOf(form));
			failed.delete(message);
			if (heard.has(form)) return;
			heard.add(form);
			// After the form's own handlers, which it has from before any submit; on the page, the document hears it.
			call(form, 'addEventListener', 'reset', (event) => {
				if (!event.defaultPrevented && call(form, 'getRootNode') !== document) delivered(form);
			});
			// On the form itself, so it is heard after the form has left the page too.
			call(form, 'addEventListener', 'draftsendfailed', () => undelivered(form));
		};
		// Heard once the form's own handlers have run, so a reset they cancel changes nothing.
		const reset = (event) => {
			const form = event.defaultPrevented ? null : draftForm(event);
			if (form) delivered(form);
		};
		document.addEventListener('input', typed, true);
		document.addEventListener('submit', submitted, true);
		document.addEventListener('draftsendstart', started);
		document.addEventListener('reset', reset);
		announcer = document.createElement('p');
		announcer.className = 'so-draft-announce';
		announcer.setAttribute('role', 'status');
		document.body.append(announcer);
		return () => {
			announcer.remove();
			announcer = null;
			document.removeEventListener('input', typed, true);
			document.removeEventListener('submit', submitted, true);
			document.removeEventListener('draftsendstart', started);
			document.removeEventListener('reset', reset);
		};
	});
}
`;

/**
 * Brings Site search, collection browsing controls and category filters back as the visitor left them in that history
 * entry. The root layout registers the snapshot once; each set of controls adds itself while it is on the page.
 */
export const SEARCH_HISTORY_JS = `/**
 * Back and Forward bring the page's searches and filters back as the visitor left them, ready to open another
 * result. SvelteKit's snapshot() holds them for each history entry, in memory and in the tab's session storage.
 *
 * One snapshot serves the whole site. Each search is known by where it is (the header, the footer, the page) and by
 * its name, and among searches alike by their order on the page, so a search in the header and one in the page each
 * get their own back, and one that is not showing when the entry comes back never hands its words to another: it
 * starts afresh when it shows. The layout mounts after the searches inside it, so on a fresh load every one showing
 * is here to restore. Nothing here imports SvelteKit, so a search shows wherever its component does.
 */

// The searches on screen, by their Site search input, their collection browsing region or their row of category pills.
const searches = new Map();

/** Which search this is, the same each time its entry is shown: where it is on the page, and its name. */
function keyOf(control) {
	const where = control.closest('header, footer, nav, aside, main')?.localName ?? '';
	if (control.getAttribute('role') === 'search') return ['collection', where, control.getAttribute('aria-label') ?? ''].join('\\n');
	// A list's row of category pills, by the name the row reads out.
	if (control.classList.contains('so-filter')) return ['filter', where, control.getAttribute('aria-label') ?? ''].join('\\n');
	const form = control.form;
	const named = form?.getAttribute('aria-labelledby');
	const name = (named && control.ownerDocument.getElementById(named)?.textContent) || form?.getAttribute('aria-label') || '';
	return [where, name.trim(), control.labels?.[0]?.textContent.trim() ?? ''].join('\\n');
}

/** The searches on screen, in their order on the page, each with its key. */
function inOrder() {
	return [...searches]
		.filter(([box]) => box.isConnected)
		.sort(([a], [b]) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1))
		.map(([box, search]) => ({ key: keyOf(box), search }));
}

/** The snapshot the root layout keeps for every search on the page. */
export const keptSearches = {
	id: 'siteorigin-searches',
	capture: () => inOrder().map(({ key, search }) => ({ key, state: search.capture() })),
	// Each search showing takes what was kept for the first search alike in the entry not yet given back.
	restore: (kept) => {
		const left = Array.isArray(kept) ? kept.filter((one) => one && typeof one.key === 'string' && one.state) : [];
		for (const { key, search } of inOrder()) {
			const at = left.findIndex((one) => one.key === key);
			if (at >= 0) search.restore(left.splice(at, 1)[0].state);
		}
	}
};

/** Register a search by its input, region or row of pills. Returns the cleanup for when the control leaves the page. */
export function rememberSearch(control, search) {
	searches.set(control, search);
	return () => {
		if (searches.get(control) === search) searches.delete(control);
	};
}
`;

/** The runtime file that tells integrations of page changes (PAGE_CHANGES_JS). */
export const PAGE_CHANGES_FILE = 'page-changes.js';
/**
 * Tells the website's integrations that ask (Integration.pageChanges) of each page a visitor moves to without a reload
 * (#3607). Written, and called once by the published layout, only while one of them is added; never in the editor's
 * preview, nor under `vite dev`.
 */
export const PAGE_CHANGES_JS = `/**
 * Some analytics services count only the page a visitor first opens. After each page the visitor moves to without
 * a reload (a link, Back, Forward, a search), once it is in place and its title set, the window hears
 * "${PAGE_CHANGE_EVENT}" with the address as the visitor sees it and the page's title, for the tags of those services
 * (Site settings > Integrations), which listen only once they may run: on a site that asks, once the visitor accepts.
 * The first page is never told, as each service's own tags count it, nor a navigation that ends where it began.
 */
import { afterNavigate } from '$app/navigation';

const address = (url) => url.pathname + url.search;

export function tellPageChanges() {
	afterNavigate(({ type, from, to }) => {
		if (type === 'enter' || !from || !to || address(from.url) === address(to.url)) return;
		dispatchEvent(new CustomEvent(${JSON.stringify(PAGE_CHANGE_EVENT)}, { detail: { url: location.href, title: document.title } }));
	});
}
`;

/**
 * Puts the page back where the visitor left it at once on Back and Forward (#1542), and shows another page a link or
 * goto leads to at its top at once (#6925). The root layout calls it once.
 */
export const HISTORY_SCROLL_JS = `/**
 * Back and Forward put the page back where the visitor left it at once, as the browser does with JavaScript off.
 * SvelteKit takes over the browser's scroll restoration and puts each history entry's position back with
 * scrollTo(x, y), which a theme's smooth scrolling (html { scroll-behavior: smooth }, there for jumps to a section)
 * turns into a long glide: moments after Back the page would still be at the section the visitor jumped to. While
 * SvelteKit restores a position, the page scrolls instantly; jumps from links stay smooth.
 *
 * A link or goto to another page shows it at its top, or at the section its address names, at once, as a full page
 * load does (#6925): SvelteKit's scrollTo(0, 0) or scrollIntoView() after putting the page in place would otherwise
 * slide the new page up from where the visitor left the old one. A link to a section of the same page is the
 * browser's own move, never seen here, and stays smooth.
 *
 * A Back or Forward within the page (between a section's address and the page's) restores in the same task as the
 * browser's popstate, heard here before SvelteKit hears it: a window's listeners hear an event in the order they were
 * added, and SvelteKit adds its own once the page has hydrated, after the layout has mounted. One to another page
 * restores as that page is put in place, after onNavigate. A page brought back from the browser's back/forward cache
 * restores as it shows again.
 *
 * A jump still scrolling when the visitor goes Back stops, or it would carry the page on past the position put back;
 * Chromium still takes the jump's last step in the next frame, so that frame puts the position back again. A link
 * followed during a jump is the same, though there the jump goes on until SvelteKit scrolls, as a move can ask it not to.
 *
 * A page that comes back shorter than the visitor left it, its content still arriving (a collection's expanded results
 * loading again, #6431), stops at its end; the position is put back once the page has grown to reach it, unless the
 * visitor has moved the page by then.
 */
import { onMount } from 'svelte';
import { onNavigate } from '$app/navigation';

const holds = new Set();
// The page root's own scroll-behavior from before the first hold, and its priority, put back after the last.
let kept = ['', ''];
// The window's own scrollTo, from before anything here stood in for it.
let native = null;
// Every element's own scrollIntoView, likewise.
let nativeInto = null;
// A scroll is under way (a smooth jump): one was heard and has not ended since.
let moving = false;
// Whether this hold stopped a jump, which takes one more step after it stops.
let stopped = false;
// The frame that puts the page back after a stopped jump's last step, while one is to come.
let correction = 0;

function cancelCorrection() {
	cancelAnimationFrame(correction);
	correction = 0;
}

/** The browser's own scrollTo and scrollIntoView back in their place, once nothing holds and no correction is to come. */
function putBack() {
	if (holds.size || correction) return;
	if (window.scrollTo === restore) window.scrollTo = native;
	if (Element.prototype.scrollIntoView === into) Element.prototype.scrollIntoView = nativeInto;
}

/**
 * The window's scrollTo while held. SvelteKit's scrollTo(x, y) is instant. After a stopped jump, where the last
 * instant scroll put the page is put back in the frame after, once the jump has taken its last step; this stays in
 * the window's place until then, so a scroll asked for in the meantime, held or not, is the one kept (a smooth one
 * goes its own way). Every other call is the window's own, as is every call once nothing holds and no frame is to
 * come (from code that kept this function).
 */
function restore(...args) {
	const pending = correction !== 0;
	cancelCorrection();
	const held = holds.size > 0;
	if (!held && !pending) {
		putBack();
		return native.apply(window, args);
	}
	const left0 = args.length >= 2 ? Number(args[0]) : NaN;
	const top0 = args.length >= 2 ? Number(args[1]) : NaN;
	const numeric = Number.isFinite(left0) && Number.isFinite(top0);
	const behavior = !numeric && typeof args[0] === 'object' ? args[0]?.behavior : undefined;
	if (held && numeric) {
		asked = { left: left0, top: top0 };
		native.call(window, { left: left0, top: top0, behavior: 'instant' });
	} else {
		// The site's own scroll wins over the position restored before it.
		asked = null;
		native.apply(window, args);
	}
	// Held, only a smooth scroll asked for is smooth; after the holds, only an instant one is instant.
	const instant = held ? behavior !== 'smooth' : behavior === 'instant';
	if (!stopped || !instant) return putBack();
	correct();
}

/**
 * Every element's scrollIntoView while a link's move is held, which SvelteKit puts a section of another page in place
 * with: the browser's own, whose position after a stopped jump is put back as restore's is. One that moves only a
 * scroller within the page leaves the page's own scroll alone.
 */
function into(...args) {
	const left = scrollX;
	const top = scrollY;
	nativeInto.apply(this, args);
	const held = holds.size > 0;
	const instant = held ? args[0]?.behavior !== 'smooth' : args[0]?.behavior === 'instant';
	if (instant && scrollX === left && scrollY === top) return;
	const pending = correction !== 0;
	cancelCorrection();
	if (instant && stopped && (held || pending)) correct();
	else putBack();
}

/** Puts the page back where it is now in the next frame, once a stopped jump has taken its last step. */
function correct() {
	const left = scrollX;
	const top = scrollY;
	correction = requestAnimationFrame(() => {
		correction = 0;
		if (scrollX !== left || scrollY !== top) native.call(window, { left, top, behavior: 'instant' });
		putBack();
	});
}

/**
 * Makes the page scroll instantly until the returned function is called, and every other hold has ended too. A jump
 * under way stops at once, or with \`stop\` false only once a scroll is asked for.
 */
function hold(stop = true) {
	if (!holds.size) {
		const style = document.documentElement.style;
		kept = [style.getPropertyValue('scroll-behavior'), style.getPropertyPriority('scroll-behavior')];
		style.setProperty('scroll-behavior', 'auto', 'important');
		// Only in place of the window's own: a stand-in some other code has put there is left as it is.
		if (window.scrollTo === native) window.scrollTo = restore;
		if (!stop && Element.prototype.scrollIntoView === nativeInto) Element.prototype.scrollIntoView = into;
		stopped = moving;
		if (stop && stopped) native.call(window, { left: scrollX, top: scrollY, behavior: 'instant' });
	}
	// A newer hold owns the page: the frame an earlier one left to put its position back would undo where this one
	// puts it (a section's scrollIntoView never passes through restore). The stopped jump's last step may still be
	// to come.
	if (correction) {
		stopped = true;
		cancelCorrection();
	}
	const key = {};
	holds.add(key);
	return () => {
		if (holds.delete(key) && !holds.size) unhold();
	};
}

function unhold() {
	holds.clear();
	putBack();
	const style = document.documentElement.style;
	if (kept[0]) style.setProperty('scroll-behavior', kept[0], kept[1]);
	else style.removeProperty('scroll-behavior');
}

/** Holds for the rest of this task: SvelteKit's own listener restores in it, after this one. */
function briefly() {
	setTimeout(hold(), 0);
}

// How long after a Back or Forward to another page the position it could not reach yet is still waited for.
const REACH_MS = 3000;
// Where SvelteKit last asked the page to scroll while held: the position it restores, if it restores one.
let asked = null;
// Ends the wait for that position, while there is one.
let reaching = null;

function stopReaching() {
	reaching?.();
	reaching = null;
}

/**
 * Content that arrives after the page is put in place, such as a collection's expanded results loading again
 * (#6431), can leave the page shorter than the visitor left it, so SvelteKit's restore stops at its end. Once the page
 * has grown enough, the position is put back, unless the visitor has moved the page themselves, another navigation
 * has begun, or it has taken too long. A page that got there, or stopped anywhere but its end, is left as it is.
 */
function reach({ left, top }) {
	stopReaching();
	const root = document.scrollingElement ?? document.documentElement;
	const farthest = () => root.scrollHeight - root.clientHeight;
	if (top <= scrollY + 1 || scrollY < farthest() - 1) return;
	// Looked at each frame rather than through a ResizeObserver, which a page root of a fixed height would never tell.
	let frame = 0;
	const check = () => {
		if (farthest() < top - 1) {
			frame = requestAnimationFrame(check);
			return;
		}
		stopReaching();
		native.call(window, { left, top, behavior: 'instant' });
	};
	// The visitor's own move; a scroll event alone may be the page's restore or its growth.
	const keys = (event) => /^(?:Arrow(?:Up|Down|Left|Right)|Page(?:Up|Down)|Home|End|Tab| )$/.test(event.key) && stopReaching();
	const inputs = ['wheel', 'touchstart', 'pointerdown'];
	for (const type of inputs) addEventListener(type, stopReaching, { capture: true, passive: true });
	addEventListener('keydown', keys, true);
	const timer = setTimeout(stopReaching, REACH_MS);
	reaching = () => {
		cancelAnimationFrame(frame);
		clearTimeout(timer);
		for (const type of inputs) removeEventListener(type, stopReaching, { capture: true });
		removeEventListener('keydown', keys, true);
	};
	frame = requestAnimationFrame(check);
}

/**
 * A link, goto or form to another page, which SvelteKit scrolls to its top or to the section the address names. A
 * shallow move keeps the page, and one to the page's own address (a filter, a search) is the site's to scroll.
 */
function toAnotherPage(navigation) {
	const from = navigation.from?.url;
	const to = navigation.to?.url;
	return !navigation.shallow && !!from && !!to && (from.origin !== to.origin || from.pathname !== to.pathname);
}

export function keepHistoryScroll() {
	// To another page: held from just before the page is put in place until the navigation has settled, or until
	// the next navigation or Back or Forward (one another onNavigate callback ended early never settles).
	let navigating = null;
	const settle = () => {
		navigating?.();
		navigating = null;
	};
	onNavigate((navigation) => {
		settle();
		stopReaching();
		if (!navigation?.complete || navigation.willUnload) return;
		const back = navigation.type === 'popstate';
		if (!back && !toAnotherPage(navigation)) return;
		// A link or goto may keep the page where it is, which SvelteKit does not say here: a scroll under way goes on.
		const release = hold(back);
		asked = null;
		const done = () => {
			release();
			if (navigating === done) navigating = null;
		};
		navigating = done;
		navigation.complete.then(
			() => {
				// Only while this is still the latest navigation and the layout is still here.
				const current = navigating === done;
				// Where the new page's own focus or scripts have moved it since is the position to keep.
				if (current && correction) {
					cancelCorrection();
					correct();
				}
				done();
				if (back && current && asked) reach(asked);
			},
			done
		);
	});
	onMount(() => {
		native = window.scrollTo;
		nativeInto = Element.prototype.scrollIntoView;
		// Only an entry SvelteKit keeps a position for: following a link to a section is the browser's own popstate,
		// whose jump stays smooth.
		const popped = (event) => {
			// Any Back or Forward, even within the page, ends a wait for where an earlier one left off.
			stopReaching();
			if (!event.state?.['sveltekit:metadata']?.historyIndex) return;
			settle();
			briefly();
		};
		const shown = (event) => {
			if (event.persisted) briefly();
		};
		// A navigation still under way as the page is left never reaches for its position in a page shown again.
		const hidden = () => {
			stopReaching();
			settle();
		};
		// A browser that cannot say when a scroll ends counts every scroll as under way.
		const ends = 'onscrollend' in window;
		const scrolled = () => (moving = true);
		const ended = () => (moving = !ends);
		window.addEventListener('popstate', popped);
		window.addEventListener('pageshow', shown);
		window.addEventListener('pagehide', hidden);
		window.addEventListener('scroll', scrolled, { passive: true });
		window.addEventListener('scrollend', ended);
		return () => {
			window.removeEventListener('popstate', popped);
			window.removeEventListener('pageshow', shown);
			window.removeEventListener('pagehide', hidden);
			window.removeEventListener('scroll', scrolled);
			window.removeEventListener('scrollend', ended);
			cancelCorrection();
			settle();
			stopReaching();
			if (holds.size) unhold();
			else putBack();
		};
	});
}
`;

/** The runtime file that cross-fades one page into the next (PAGE_TRANSITION_JS). */
export const PAGE_TRANSITION_FILE = 'page-transition.js';

/** The attribute on the page root while a page fades into the next: `leaving`, then `arrived` once the next is in place. */
export const PAGE_FADE_ATTR = 'data-so-page-fade';

/**
 * How long the page left behind takes to fade, in milliseconds. NN/g found fades over 500ms felt slow, and the
 * browser's own cross-fade takes 250ms.
 */
export const PAGE_FADE_MS = 250;

/**
 * The cross-fade between pages, in site.css while the site's motion style asks for it (shared/motion.ts). Only the
 * page left behind is captured: it fades out over the next page, already in place underneath, which a visitor can click
 * and scroll from the first frame. Over an opaque page that is the same picture as fading one into the other.
 */
export const PAGE_TRANSITION_CSS = `/* Pages cross-fade into one another (runtime/${PAGE_TRANSITION_FILE}): the page left behind fades out over the next. */
html[${PAGE_FADE_ATTR}]::view-transition { pointer-events: none; }
/* One picture of the whole page: nothing on it fades on its own, and the next page is never captured. */
html[${PAGE_FADE_ATTR}] * { view-transition-name: none !important; }
html[${PAGE_FADE_ATTR}="arrived"] { view-transition-name: none; }
html[${PAGE_FADE_ATTR}]::view-transition-group(root) { animation: none; }
@media (prefers-reduced-motion: no-preference) {
  html[${PAGE_FADE_ATTR}]::view-transition-old(root) { animation: so-page-fade ${PAGE_FADE_MS}ms cubic-bezier(0.22, 1, 0.36, 1) both; }
}
@keyframes so-page-fade { to { opacity: 0; } }
`;

/** The type of the browser's cross-document transition between pages served as plain HTML (STATIC_PAGE_TRANSITION_CSS). */
export const STATIC_PAGE_FADE_TYPE = 'so-page-fade';

/**
 * The cross-fade between two pages served as plain HTML (#5050), which load as whole documents and run no script: the
 * browser's own cross-document View Transitions, opted into by both pages with `@view-transition`, in a style element in
 * the head of each (see generator/routes.ts). Only while the visitor has not asked for reduced motion, so the browser
 * then loads the next page at once, as one without View Transitions does. As on the pages whose scripts run, the page
 * is one picture while it fades, nothing on it moving on its own, and the fade takes no pointer events of its own; the
 * rules hold only during the transition (its type), so they change nothing about the page otherwise.
 */
export const STATIC_PAGE_TRANSITION_CSS = `@media (prefers-reduced-motion: no-preference) { @view-transition { navigation: auto; types: ${STATIC_PAGE_FADE_TYPE}; } }
html:active-view-transition-type(${STATIC_PAGE_FADE_TYPE})::view-transition { pointer-events: none; }
html:active-view-transition-type(${STATIC_PAGE_FADE_TYPE}) * { view-transition-name: none !important; }`;

/**
 * Cross-fades one page into the next as a visitor moves around the site (#3511). The root layout calls it once, on
 * the website only: the editor's preview changes pages at once.
 */
export const PAGE_TRANSITION_JS = `/**
 * One page cross-fades into the next as a visitor follows a link, with the browser's View Transitions: a picture of
 * the page left behind fades out over the next, which is in place underneath and answers clicks and scrolling at once.
 * SvelteKit waits for each onNavigate callback before it puts the next page in place, so this one waits only until the
 * browser has its picture of the page, never longer than a moment, and never for the fade.
 *
 * Every other change is instant, as without this: Back and Forward (whose position history-scroll.js puts back at
 * once), a link within the page, a change of the page's own address (a search, a filter), a page that loads as a whole
 * document, a browser without View Transitions, a tab out of sight and a visitor who asks for reduced motion. So is a
 * change while a fade is still running, which ends that fade: a visitor clicking on through never waits for one.
 */
import { onNavigate } from '$app/navigation';

const ATTR = '${PAGE_FADE_ATTR}';
// How long SvelteKit is held for the browser's picture of the page before the page simply changes.
const CAPTURE_MS = 100;
// How long the fade waits for the next page to be in place before it is let go and the page simply changes.
const ARRIVE_MS = 1000;

/** Whether this navigation fades: to another page of the site, within the document, while it can be seen. */
function fades(navigation) {
	if (navigation.willUnload || navigation.shallow) return false;
	if (navigation.type !== 'link' && navigation.type !== 'goto' && navigation.type !== 'form') return false;
	const from = navigation.from?.url;
	const to = navigation.to?.url;
	if (!from || !to || from.origin !== to.origin || from.pathname === to.pathname) return false;
	if (typeof document.startViewTransition !== 'function' || document.visibilityState !== 'visible') return false;
	return !matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** Waits for the promise, or fails after so many milliseconds. */
function within(promise, ms) {
	let timer;
	return Promise.race([promise, new Promise((_, fail) => (timer = setTimeout(fail, ms, new Error('The next page took too long.'))))]).finally(() => clearTimeout(timer));
}

export function crossFadePages() {
	// The fade under way, and what ends it at once.
	let current = null;

	const end = () => current?.skip();

	onNavigate((navigation) => {
		// A change while a fade is still running ends that fade, and is itself instant.
		const busy = current !== null;
		end();
		if (busy || !fades(navigation)) return;
		const root = document.documentElement;
		return new Promise((release) => {
			let transition = null;
			// The browser asked for the next page (the update callback ran), or the wait for it was given up.
			let asked = false;
			const fade = {
				skip: () => {
					transition?.skipTransition();
					done();
				}
			};
			const done = () => {
				clearTimeout(watchdog);
				release();
				if (current !== fade) return;
				current = null;
				root.removeAttribute(ATTR);
				removeEventListener('popstate', end);
			};
			// The browser never got its picture in time (a frame that never came): the page changes at once.
			const watchdog = setTimeout(() => {
				if (asked) return;
				asked = true;
				fade.skip();
			}, CAPTURE_MS);
			current = fade;
			// A step through history the page takes on its own (a section's address) ends the fade too.
			addEventListener('popstate', end);
			root.setAttribute(ATTR, 'leaving');
			try {
				transition = document.startViewTransition(async () => {
					// Too late: the page has changed at once, and this fade is over.
					if (asked || current !== fade) return;
					asked = true;
					clearTimeout(watchdog);
					release();
					await within(navigation.complete, ARRIVE_MS);
					if (current === fade) root.setAttribute(ATTR, 'arrived');
				});
			} catch {
				done();
				return;
			}
			// A fade that fails or is skipped only means the page changed at once.
			for (const settled of [transition.ready, transition.updateCallbackDone, transition.finished]) settled.catch(() => {});
			transition.finished.then(done, done);
		});
	});
}
`;

/** The runtime file that loads a page again once a newer build of the website is published (NEW_VERSION_JS). */
export const NEW_VERSION_FILE = 'new-version.js';

/**
 * How long after a page is put in place the answer that a newer build is published still loads it again, in
 * milliseconds: later, the visitor is using the page, and the next move to another does it.
 */
export const NEW_VERSION_LATE_MS = 3000;

/**
 * A page a visitor moves to is loaded again, whole, once a newer build of the website is published (#6452). The root
 * layout calls it once, on the website only: the editor's preview is always the site as it is.
 */
export const NEW_VERSION_JS = `/**
 * SvelteKit shows a page it already has in the browser (one the visitor has been to, or one it loaded ahead as the
 * pointer passed over a link) from what it has, and asks whether the website has a newer build only when a page fails
 * to load or the visitor comes back to the tab. So a page visited before a change would show the old prices, and the
 * next page, which the browser did not have, the new ones.
 *
 * As each move to another page starts, the website is asked which build it serves (SvelteKit's _app/version.json).
 * The move never waits for the answer: the page is put in place as ever, and loads again from the website if the
 * answer is a newer build. A reload keeps the visitor's place, a message they were writing and the browser's history
 * as SvelteKit has them, and asks the website for the page even where the browser may keep a copy of it. A move
 * within the page (a search or a filter rewriting its address) asks nothing.
 */
import { onNavigate } from '$app/navigation';
import { navigating, updated } from '$app/state';

// An answer this long after the page is in place leaves the page as it is: the next move to another page acts on it.
const LATE_MS = ${NEW_VERSION_LATE_MS};

/** Whether this navigation puts another page of the site in place. */
function toAnotherPage(navigation) {
	const from = navigation.from?.url;
	const to = navigation.to?.url;
	return !navigation.shallow && !!from && !!to && from.pathname !== to.pathname;
}

/** Waits until the page has stopped scrolling: a theme's smooth scrolling takes a moment to reach the page's place. */
async function atRest() {
	let from;
	do {
		from = scrollY;
		await new Promise((rested) => setTimeout(rested, 100));
	} while (scrollY !== from);
}

export function loadNewVersion() {
	// The latest move's, aborted once its page is not to load again: the visitor has moved on from it, or is using it.
	let latest;
	onNavigate((navigation) => {
		latest?.abort();
		if (!toAnotherPage(navigation)) return;
		const own = (latest = new AbortController());
		const { signal } = own;
		// What the visitor does, never an event a script on the page sends.
		const stop = (event) => event.isTrusted && own.abort();
		for (const type of ['popstate', 'input', 'submit']) addEventListener(type, stop, { capture: true, signal });
		const newer = updated.check();
		const arrived = async () => {
			const since = performance.now();
			if (!(await newer)) return;
			await atRest();
			if (signal.aborted || performance.now() - since > LATE_MS) return;
			// Another move is under way, which asks for itself; or the website cannot be reached, and this page can be read.
			if (navigating.complete || !navigator.onLine) return;
			location.reload();
		};
		// A move that is given up (the visitor went elsewhere first) has no page to load again.
		navigation.complete.then(arrived, () => {}).then(() => own.abort());
	});
}
`;

/**
 * The note the draft keeper puts after a form whose message it gave back (DRAFTS_JS), in site.css: the size and ink
 * of the text around it, with the weight of an outcome and a mark one line tall, a step below the form. Its class
 * adds no weight (:where), so a theme's own rules for it win; as a paragraph it still outweighs a theme's reset of
 * every paragraph's margin, which site.css comes after.
 */
export const DRAFT_NOTE_CSS = `/* The note after a form whose message came back with Back, saying whether it went (runtime/drafts.js). */
p:where(.so-draft-note) { display: flex; align-items: flex-start; gap: var(--so-space-xs, 0.5rem); max-width: 38em; margin: var(--so-space-md, 1rem) 0 0; font-weight: 550; color: inherit; }
:where(.so-draft-note__mark) { flex: none; width: 1.05em; height: 1.05em; margin-block-start: calc((1lh - 1.05em) / 2); }
/* The live region that reads the note out: on the page for screen readers only. */
.so-draft-announce { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden; clip-path: inset(50%); white-space: nowrap; border: 0; }
`;

/**
 * Rewrites the built not-found page so it works at any address (see generateSiteHandle). Plain JavaScript, written
 * with String.raw so its regular expressions keep their backslashes.
 */
export const NOT_FOUND_JS = String.raw`/**
 * Makes the not-found page work at any address. It is built at the root of the website, so the addresses in it that
 * are relative ("./about/", "./_app/…": its links, styles, scripts and images) are relative to the root, but a host
 * serves it at whatever address was missing, however deep, where they would lead nowhere. Each becomes an address
 * from the root, under the sub-path the site is built for, and SvelteKit starts from there rather than from the
 * address the browser shows. Links to sections the page does not have ("#pricing", in the shared header or footer)
 * go to the page that has the section. The site's server hook (handle.server.js) calls this while the site is built.
 */

/** Scripts and styles whole, or a start tag as Svelte writes one: values in double quotes, quotes inside them escaped. */
const PARTS = /<script(?=[\s/>])[^>]*>[\s\S]*?<\/script\s*>|<style(?=[\s/>])[^>]*>[\s\S]*?<\/style\s*>|<[a-zA-Z][^\s/>]*(?:\s+[^\s"'=<>/]+(?:="[^"]*")?)*\s*\/?>/gi;
const ATTRIBUTE = /(\s)([^\s"'=<>/]+)="([^"]*)"/g;
const URL_ATTRIBUTES = ['href', 'xlink:href', 'src', 'action', 'formaction', 'poster'];
const SRCSET_ATTRIBUTES = ['srcset', 'imagesrcset'];
/** Not relative to the page: with a scheme ("https:", "mailto:"), from the root or another host, a query or a fragment. */
const NOT_RELATIVE = /^(?:[a-z][a-z\d+.-]*:|[/#?])/i;
/** HTML's whitespace, which separates srcset candidates (a no-break space does not). */
const SPACE = /[\t\n\f\r ]/;

/** "./about/" as "/my-site/about/"; an address that is not relative to the page, or leads off the site, stays. */
function fromRoot(url, base) {
	if (!url || NOT_RELATIVE.test(url)) return url;
	const to = new URL(url, 'http://site' + base + '/');
	// " https://example.org/" (browsers drop the spaces) or "\\example.org" is another site.
	if (to.origin !== 'http://site') return url;
	return to.pathname + to.search + to.hash;
}

/** Each candidate in a srcset, read as browsers read it: its address runs to the next space, and commas end it. */
function srcsetFromRoot(value, base) {
	let out = '';
	let i = 0;
	while (i < value.length) {
		let j = i;
		while (j < value.length && (SPACE.test(value[j]) || value[j] === ',')) j++;
		out += value.slice(i, j);
		i = j;
		if (i >= value.length) break;
		while (j < value.length && !SPACE.test(value[j])) j++;
		const word = value.slice(i, j);
		const url = word.replace(/,+$/, '');
		out += fromRoot(url, base) + word.slice(url.length);
		i = j;
		if (word.length > url.length) continue;
		// Its descriptors ("640w", "2x") run to the next comma outside brackets.
		for (let depth = 0; j < value.length; j++) {
			const c = value[j];
			if (c === '(') depth++;
			else if (c === ')') depth = Math.max(0, depth - 1);
			else if (c === ',' && !depth) break;
		}
		out += value.slice(i, j);
		i = j;
	}
	return out;
}

/** The url() addresses in a style attribute, whose quotes Svelte writes as &quot;: quoted, they may hold anything. */
const STYLE_URL = /url\(\s*(?:(&quot;|&#39;|')(.*?)\1|([^\s)'"&][^\s)'"]*))\s*\)/gi;
function styleFromRoot(value, base) {
	return value.replace(STYLE_URL, (match, quote, quoted, bare) => {
		const url = quote ? quoted : bare;
		const to = fromRoot(url, base);
		return to === url ? match : 'url(' + (quote || '') + to + (quote || '') + ')';
	});
}

/**
 * A link to a section ("#pricing") the page does not have goes to the page that has it. One with nowhere known to go
 * is listed in missing, for the page to get an empty target: a static build refuses a link to a section its page lacks.
 */
/** Whether SvelteKit's build can read an ID as an address fragment ("100%" it cannot). */
function decodes(id) {
	try {
		return decodeURIComponent(id) !== undefined;
	} catch {
		return false;
	}
}

function sectionFromRoot(value, base, sections, ids, missing) {
	const id = value.slice(1);
	if (Object.hasOwn(sections, id)) return base + sections[id] + value;
	// "#" and "#top" go to the top of any page.
	if (/^\S+$/.test(id) && id.toLowerCase() !== 'top' && !ids.has(id) && decodes(id)) missing.add(id);
	return value;
}

function tagFromRoot(tag, base, sections, ids, missing) {
	return tag.replace(ATTRIBUTE, (attribute, space, name, value) => {
		const key = name.toLowerCase();
		let to = value;
		if (URL_ATTRIBUTES.includes(key)) to = value[0] === '#' ? sectionFromRoot(value, base, sections, ids, missing) : fromRoot(value, base);
		else if (SRCSET_ATTRIBUTES.includes(key)) to = srcsetFromRoot(value, base);
		else if (key === 'style') to = styleFromRoot(value, base);
		return to === value ? attribute : space + name + '="' + to + '"';
	});
}

/** SvelteKit's start script works out the site's root from the address shown unless told, and loads the app from it. */
function startFromRoot(script, base) {
	if (!script.includes('__sveltekit_')) return script;
	return script
		.replace(/new URL\((["'])\.\.?(?:\/\.\.)*\1, location\)\.pathname\.slice\(0, -1\)/g, JSON.stringify(base))
		.replace(/import\((["'])([^"'\s]*)\1\)/g, (match, quote, url) => {
			const to = fromRoot(url, base);
			return to === url ? match : 'import(' + JSON.stringify(to) + ')';
		});
}

/**
 * The page's HTML with every address relative to the page made an address from the root, under base ("" or
 * "/my-site"), and links to the sections listed ({ pricing: "/" }) sent to the page that has each.
 */
export function publishNotFound(html, base, sections) {
	// The sub-path as vite.config.js and SiteOrigin Studio accept it; anything else is the root.
	const root = typeof base === 'string' && /^(\/[\w.-]+)*$/.test(base) && !base.split('/').some((s) => s === '.' || s === '..') ? base : '';
	const jumps = sections && typeof sections === 'object' ? sections : {};
	// The sections the page has: the IDs its start tags carry.
	const ids = new Set();
	for (const [part] of html.matchAll(PARTS)) if (!/^<(script|style)(?=[\s/>])/i.test(part)) for (const [, , name, value] of part.matchAll(ATTRIBUTE)) if (name.toLowerCase() === 'id') ids.add(value);
	const missing = new Set();
	const out = html.replace(PARTS, (part) => {
		if (/^<style(?=[\s/>])/i.test(part)) return part;
		if (!/^<script(?=[\s/>])/i.test(part)) return tagFromRoot(part, root, jumps, ids, missing);
		const open = /^<script[^>]*>/i.exec(part)[0];
		return tagFromRoot(open, root, jumps, ids, missing) + startFromRoot(part.slice(open.length), root);
	});
	if (!missing.size) return out;
	// Outside the part of the page SvelteKit hydrates, so the page starts as it was rendered.
	const targets = [...missing].map((id) => '<span id="' + id + '"></span>').join('');
	const end = out.toLowerCase().lastIndexOf('</body>');
	return end < 0 ? out + targets : out.slice(0, end) + targets + out.slice(end);
}
`;
