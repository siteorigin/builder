/**
 * Comments under an entry's page (#5779, #5742): the region a collection's entries show its comments in, after the
 * entry's layout, from the provider the collection chooses (shared/comments.ts). It is plain, portable source: a small
 * Svelte helper, `CommentRegion.svelte`, and each provider's own client, `comment-<id>.js`, which the region loads only
 * once the visitor may see the comments. Nothing of the provider loads before then: on a site that asks for consent,
 * not before the visitor accepts (generator/privacy-consent.ts), and with click-to-load, not before they press Load
 * comments. Each entry's thread is its collection's ID and its own, never its slug, so a renamed entry keeps its
 * comments.
 *
 * The region needs the page's script, so an entry page that shows comments keeps it (static-pages.ts): mounting and
 * taking the comments away run as the page opens and closes, on its first load and on every move within the site.
 *
 * The editor's variant never loads a provider: it shows where the comments go and which provider shows them.
 */
import type { ProjectState } from '@shared/types';
import { CONSENT_PURPOSE_ATTRS, asksConsent, runsAdvertising } from '@shared/integrations';
import { collectionComments, commentAdapter, commentOrigins, type CommentAdapter, type CommentScheme } from '@shared/comments';
import { isDraftEntry, siteEntries } from '@shared/collections';
import { colorSchemeMode, resolvedCss } from '@shared/color-scheme';
import { parseColor } from '@shared/color';
import { relativeLuminance } from '@shared/contrast';
import { effectiveTokens } from '@engine/effective-tokens';
import { derived } from './cache';
import { RUNTIME_DIR, js, relImport } from './primitives';
import { CONSENT_CHOICE_EVENT } from './turnstile';

export const COMMENT_REGION_FILE = 'CommentRegion.svelte';
/** The visitor text only an entry's comment region says (and consentSettings, which the consent banner's button says too). */
export const COMMENT_TEXT_KEYS = ['commentsTitle', 'commentsLoad', 'commentsFrom', 'commentsConsent'];
/** A provider's client in the website, by its adapter's ID. */
export const commentClientFile = (provider: string): string => `comment-${provider}.js`;
/**
 * The attribute on an entry's comment region. The consent script gives focus back to the region whose Privacy settings
 * button opened the banner (privacy-consent.ts), as it does to a form's Turnstile check.
 */
export const COMMENTS_ATTR = 'data-so-comments';

/** A comment provider the website loads, with every address it loads from: its own, and the author's own copies of it. */
export interface CommentService {
  provider: string;
  name: string;
  origins: string[];
}

/**
 * The comment providers the website loads, each once, by ID: those of the collections whose entries' pages show
 * comments, while at least one of their entries is on the website (a draft or an entry not yet published shows none).
 * Each names the addresses it loads from, its own and the author's own, sorted.
 */
function services(state: ProjectState): CommentService[] {
  const live = new Set<string>();
  for (const { collection, entry } of siteEntries(state)) if (!isDraftEntry(entry)) live.add(collection.settings.id);
  const origins = new Map<string, Set<string>>();
  for (const id of [...live].sort()) {
    const on = collectionComments(state.collections[id].settings);
    if (!on) continue;
    const known = origins.get(on.adapter.id) ?? new Set<string>();
    for (const origin of commentOrigins(on.comments)) known.add(origin);
    origins.set(on.adapter.id, known);
  }
  return [...origins.keys()].sort().map((provider) => ({
    provider,
    name: commentAdapter(provider)!.name,
    origins: [...origins.get(provider)!].sort()
  }));
}

/** The comment providers the website loads (services), worked out once per state. */
export const commentServices = (state: ProjectState): CommentService[] => derived(state, 'commentServices', services);

/**
 * The comment providers as the consent fingerprint counts them (privacy-consent.ts consentPolicy): each provider by ID,
 * with the addresses it loads from. Another provider, or another address, asks again; another collection with the same
 * provider at the same address does not.
 */
export const commentConsentHosts = (state: ProjectState): string[] =>
  commentServices(state).map((s) => [s.provider, ...s.origins].join(' '));

/** Whether an entry page the website loads comments on is on it (a draft's or an unpublished entry's never is). */
export const usesComments = (state: ProjectState): boolean => commentServices(state).length > 0;

/** Whether some entry page of the site has a collection that shows comments: a draft's too, whose preview shows where they go. */
const hasRegion = (state: ProjectState): boolean => siteEntries(state).some((e) => !!collectionComments(e.collection.settings));

/**
 * Whether the site holds CommentRegion.svelte: the same in the website and the editor's preview, since the preview's
 * copy of a file stands in for the project's own (a file only the preview had would be taken away as obsolete).
 */
export const writesCommentRegion = (state: ProjectState): boolean => derived(state, 'commentRegion', hasRegion);

/** The comments an entry's page shows, with their provider, or null: the editor's preview shows where a draft's go too. */
export function entryComments(
  state: ProjectState,
  collectionId: string,
  entryId: string,
  instrument = false
): { adapter: CommentAdapter; settings: Record<string, string>; clickToLoad: boolean } | null {
  const collection = state.collections[collectionId];
  const on = collectionComments(collection?.settings);
  if (!on || (!instrument && isDraftEntry(collection.entries[entryId]))) return null;
  return { adapter: on.adapter, settings: on.comments.settings, clickToLoad: on.comments.clickToLoad };
}

/**
 * How the region tells which palette the page is drawn in, for the provider to match: a site with one palette is light
 * or dark as its opaque page background is (light when it is see-through), worked out here; one with two follows the device (`system`), or the visitor's
 * choice on the Light/Dark switch and then the device (`toggle`), as the page reads them.
 */
export function commentSchemeMode(state: ProjectState): CommentScheme | 'system' | 'toggle' {
  const mode = colorSchemeMode(state.tokens);
  if (mode !== 'single') return mode;
  const background = resolvedCss(effectiveTokens(state), 'color.background');
  // A background that lets what is under it show through can't say: light, as most pages are.
  const rgb = background ? parseColor(background) : null;
  return rgb && rgb.a >= 1 && relativeLuminance(rgb) < 0.18 ? 'dark' : 'light';
}

/** What an entry's page says of itself to its comments' provider (CommentMountContext, less what the page knows). */
export interface EntryCommentFacts {
  collectionId: string;
  entryId: string;
  /** The entry's canonical address, or null when the site has no public address (the page's own address stands in). */
  url: string | null;
  title: string;
  language: string;
}

/**
 * The comment region of an entry's page, or null when it shows none: its import, for the page's script, and its markup,
 * which follows the entry's layout. The website's region loads the provider's client (`load`) when the visitor may see
 * the comments; the editor's preview names the provider and imports nothing of it.
 */
export function entryCommentRegion(
  state: ProjectState,
  file: string,
  facts: EntryCommentFacts,
  instrument = false
): { imports: string; markup: string } | null {
  const on = entryComments(state, facts.collectionId, facts.entryId, instrument);
  if (!on) return null;
  const region = `${RUNTIME_DIR}/${COMMENT_REGION_FILE}`;
  const imports = `\timport So_CommentRegion from ${js(relImport(file, region))};`;
  if (instrument) return { imports, markup: `<So_CommentRegion provider={${js(on.adapter.name)}} />` };
  const client = relImport(file, `${RUNTIME_DIR}/${commentClientFile(on.adapter.id)}`);
  const props: Array<[string, string]> = [
    ['provider', js(on.adapter.name)],
    ['load', `() => import(${js(client)})`],
    ['collectionId', js(facts.collectionId)],
    ['entryId', js(facts.entryId)],
    ['url', js(facts.url)],
    ['title', js(facts.title)],
    ['language', js(facts.language)],
    ['scheme', js(commentSchemeMode(state))],
    ['settings', js(on.settings)],
    ['clickToLoad', js(on.clickToLoad)]
  ];
  if (on.adapter.advertising) props.push(['advertising', 'true']);
  return { imports, markup: `<So_CommentRegion\n${props.map(([k, v]) => `\t${k}={${v}}`).join('\n')}\n/>` };
}

/** A provider's client as the website holds it: its adapter's module, under the note every generated file carries. */
export const commentClientJs = (adapter: CommentAdapter): string =>
  `// Generated by SiteOrigin Studio. Do not edit: changes are overwritten.\n// The ${adapter.name.replace(/[\r\n]+/g, ' ')} comments of the site's entry pages (CommentRegion.svelte loads it).\n\n${adapter.client}`;

/** The region's rules: its own column under the entry, at the reading width, in the site's type and colours. */
const REGION_STYLE = `<style>
	.so-comments {
		box-sizing: border-box;
		max-width: calc(var(--so-container-reading, 42rem) + 2 * var(--so-container-gutter, 1.5rem));
		margin-inline: auto;
		padding: var(--so-space-xl, 2rem) var(--so-container-gutter, 1.5rem);
	}
	.so-comments__title {
		margin: 0 0 var(--so-space-md, 1rem);
		font-family: var(--so-text-h2-family, inherit);
		font-size: var(--so-text-h3-size, 1.5rem);
		line-height: var(--so-text-h3-line-height, 1.3);
		font-weight: var(--so-text-h2-weight, 600);
	}
	.so-comments__gate {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--so-space-xs, 0.5rem) var(--so-space-md, 1rem);
	}
	.so-comments__note {
		margin: 0;
		max-width: 60ch;
		color: var(--so-color-muted, inherit);
	}
	.so-comments__button {
		min-height: 44px;
		padding: 0.5rem 1.25rem;
		border: 1px solid transparent;
		border-radius: var(--so-radius-md, 8px);
		background: var(--so-btn-bg, var(--so-color-text, CanvasText));
		color: var(--so-btn-fg, var(--so-color-background, Canvas));
		font: inherit;
		font-weight: 600;
		cursor: pointer;
	}
	.so-comments__button:hover {
		background: var(--so-btn-bg-hover, var(--so-btn-bg, var(--so-color-text, CanvasText)));
	}
	.so-comments__button:focus-visible {
		outline: 2px solid var(--so-color-focus, Highlight);
		outline-offset: 2px;
	}
	.so-comments__thread:focus {
		outline: none;
	}
	@media print {
		.so-comments {
			display: none;
		}
	}
</style>
`;

/** The editor's region: where the comments go, and which provider shows them there on the published site. */
const EDITOR_REGION = `<script>
	/** Where an entry's comments go (#5779). The editor never loads a comment provider: it names the one the published site loads. */
	let { provider = '' } = $props();
</script>

<section class="so-comments so-comments--editor" aria-label="Comments">
	<p class="so-comments__note">{\`Comments from \${provider} show here on your published site. The editor doesn’t load them.\`}</p>
</section>

<style>
	.so-comments {
		box-sizing: border-box;
		max-width: calc(var(--so-container-reading, 42rem) + 2 * var(--so-container-gutter, 1.5rem));
		margin: var(--so-space-lg, 1.5rem) auto;
		padding: var(--so-space-lg, 1.5rem) var(--so-container-gutter, 1.5rem);
		border: 1px dashed color-mix(in srgb, currentColor 35%, transparent);
		border-radius: var(--so-radius-md, 8px);
	}
	.so-comments__note {
		margin: 0;
		color: var(--so-color-muted, inherit);
	}
</style>
`;

/**
 * The region, as the website runs it (or, with `instrument`, the editor's). `asks`: the site asks visitors for consent,
 * so the comments wait for their yes.
 *
 * The comments load into a fresh element of the region once the page runs and the visitor may see them: at once, or
 * once they press Load comments (`clickToLoad`), and on a site that asks, only while they accept. Each load has an
 * AbortSignal of its own and ends with the provider's `dispose`: when the page goes (a move to another page of the
 * site included), when the visitor withdraws consent (before the page reloads for it), and when the palette changes
 * under a provider that can't follow it in place. A press is for one thread only: a withdrawal forgets it.
 */
export function commentRegionSvelte(asks: boolean, instrument = false, asksMarketing = false): string {
  if (instrument) return EDITOR_REGION;
  return `<script>
	/**
	 * The comments under an entry's page (#5779): a region named Comments, after the entry's layout, that loads the
	 * collection's comment provider into itself once the visitor may see them. \`load\` imports the provider's client
	 * (comment-<id>.js), whose \`mount(target, context)\` returns what takes them away again (\`dispose\`).
	 */
	import { dev } from '$app/env';
	import { flushSync, onMount, tick, untrack } from 'svelte';
	import { fill, visitorText, visitorTextLang } from './visitor-text.js';
	let {
		provider = '',
		load,
		collectionId = '',
		entryId = '',
		url = null,
		title = '',
		language = '',
		scheme = 'light',
		settings = {},
		clickToLoad = true,
		advertising = false
	} = $props();
	// Whether the comments wait for the visitor to accept the site's optional services: never under \`vite dev\`, where
	// the layout leaves out the banner that would ask.
	const ASKS = !dev && ${asks};
	// Whether the site asks about Marketing on its own, which comments that carry advertising wait for too.
	const MARKETING = ${asksMarketing};
	const text = visitorText();
	const textLang = visitorTextLang();
	/** The entry's thread: its collection's ID and its own, never its address. */
	const thread = $derived(collectionId + '/' + entryId);
	let mounted = $state(false);
	let consented = $state(!ASKS);
	/** The thread the visitor asked to load: another thread shows its own button again. */
	let shown = $state('');
	/** The thread whose comments could not load: it shows Load comments again, to try once more. */
	let failed = $state('');
	/** The palette the page is drawn in now. */
	let palette = $state('light');
	/** Bumped to load the comments again, for a palette their provider can't follow in place. */
	let again = $state(0);
	let region = $state();
	let box = $state();
	let retry = $state();
	/** The comments loaded now, until they are taken away: what the provider's client returned, and their palette. */
	let current = null;
	const DARK = '(prefers-color-scheme: dark)';
	const paletteNow = () => {
		if (scheme === 'light' || scheme === 'dark') return scheme;
		const chosen = scheme === 'toggle' ? document.documentElement.getAttribute('data-so-theme') : null;
		return chosen === 'light' || chosen === 'dark' ? chosen : matchMedia(DARK).matches ? 'dark' : 'light';
	};
	onMount(() => {
		mounted = true;
		palette = paletteNow();
		const follow = () => (palette = paletteNow());
		const media = matchMedia(DARK);
		media.addEventListener('change', follow);
		const observer = scheme === 'toggle' ? new MutationObserver(follow) : null;
		observer?.observe(document.documentElement, { attributes: true, attributeFilter: ['data-so-theme'] });
		// A provider that had to reload the page for these comments kept what asked for them: it holds only with consent.
		try {
			const kept = sessionStorage.getItem('so-comments-load');
			if (kept) sessionStorage.removeItem('so-comments-load');
			if (kept) shown = kept;
		} catch {
			// A browser that keeps nothing.
		}
		const heard = (event) => {
			// Comments go by the visitor's Analytics answer, as embedded widgets do, and those that carry advertising by
			// their Marketing answer too, where the site asks for one.
			const root = document.documentElement;
			consented =
				root.getAttribute('${CONSENT_PURPOSE_ATTRS.analytics}') === 'accept' &&
				(!(MARKETING && advertising) || root.getAttribute('${CONSENT_PURPOSE_ATTRS.marketing}') === 'accept');
			// A withdrawn yes forgets the press, so a later yes never loads the comments unasked.
			if (!consented) shown = '';
			// Taken away at once, before a withdrawal reloads the page.
			if (event)
				try {
					flushSync();
				} catch {
					// Heard while Svelte was updating the page: it takes them away as it finishes.
				}
		};
		if (ASKS) {
			heard();
			document.addEventListener('${CONSENT_CHOICE_EVENT}', heard);
		}
		return () => {
			media.removeEventListener('change', follow);
			observer?.disconnect();
			if (ASKS) document.removeEventListener('${CONSENT_CHOICE_EVENT}', heard);
		};
	});
	// Another thread forgets the press, and the last thread's failure.
	$effect.pre(() => {
		if (shown && shown !== thread) shown = '';
		if (failed && failed !== thread) failed = '';
	});
	/** Whether the comments wait for the visitor's yes. */
	const waits = $derived(!consented);
	/**
	 * Whether the comments load now: once the page runs and they may, at once (unless they just failed to) or once the
	 * visitor pressed for them.
	 */
	const loads = $derived(mounted && !waits && (shown === thread || (!clickToLoad && failed !== thread)));
	const dispose = (handle) => {
		try {
			handle?.dispose();
		} catch (error) {
			console.error(error);
		}
	};
	$effect(() => {
		const into = box;
		if (!loads || !into || typeof load !== 'function') return;
		void again;
		const controller = new AbortController();
		const target = into.appendChild(document.createElement('div'));
		const at = thread;
		const context = {
			collectionId,
			entryId,
			thread,
			url: url || location.origin + location.pathname,
			title,
			language,
			colorScheme: 'light',
			settings: { ...settings },
			signal: controller.signal,
			failed: (error) => controller.signal.aborted || fail(error)
		};
		let made = null;
		// Comments that could not load show Load comments again, with focus on it where it was in the region still.
		const fail = (error) => {
			console.error(error);
			if (controller.signal.aborted) return;
			const focus = document.activeElement;
			const refocus = !!focus && (focus === region || into.contains(focus));
			failed = at;
			shown = '';
			if (refocus) tick().then(() => retry?.focus());
		};
		load().then((client) => {
			// Gone, or about to go: the page moved to another thread, or the visitor said no, as the client loaded.
			if (controller.signal.aborted || at !== untrack(() => thread) || !untrack(() => loads)) return;
			// In the palette the page is in as they mount, whatever it was as they began to load (read from the page:
			// word of a change made in this same task may not have come yet).
			context.colorScheme = paletteNow();
			let handle;
			try {
				handle = client.mount(target, context) ?? null;
			} catch (error) {
				return fail(error);
			}
			// Taken away while they mounted (a withdrawal their own code set off): they go at once.
			if (controller.signal.aborted) return dispose(handle);
			made = current = { handle, scheme: context.colorScheme };
		}, fail);
		return () => {
			controller.abort();
			if (current === made) current = null;
			dispose(made?.handle);
			target.remove();
		};
	});
	/** Moves the comments loaded now to \`next\`: in place where their provider can, else by loading them again. */
	function repaint(next) {
		if (!current || current.scheme === next) return;
		if (typeof current.handle?.setColorScheme !== 'function') return void again++;
		current.scheme = next;
		try {
			current.handle.setColorScheme(next);
		} catch (error) {
			console.error(error);
		}
	}
	$effect(() => {
		const next = palette;
		untrack(() => repaint(next));
	});
	async function show() {
		// Focus waits on the region while the button goes, and goes on into the comments.
		region?.focus({ preventScroll: true });
		shown = thread;
		failed = '';
		await tick();
		if (document.activeElement === region) box?.focus();
	}
</script>

<section class="so-comments" aria-labelledby="so-comments-title" ${COMMENTS_ATTR}="" tabindex="-1" bind:this={region}>
	<h2 class="so-comments__title" id="so-comments-title" lang={textLang('commentsTitle')}>{text().commentsTitle}</h2>
	{#if loads}
		<div class="so-comments__thread" tabindex="-1" bind:this={box}></div>
	{:else if mounted && waits}
		<!-- On a site that asks, the comments wait for the visitor's yes, which the Privacy settings button asks for. -->
		<div class="so-comments__gate">
			<p class="so-comments__note" lang={textLang('commentsConsent')}>{fill(text().commentsConsent, { provider })}</p>
			<button type="button" class="so-comments__button" data-so-consent="open" lang={textLang('consentSettings')}>{text().consentSettings}</button>
		</div>
	{:else if mounted}
		<div class="so-comments__gate">
			{#if failed === thread}
				<p class="so-comments__note" role="alert" lang={textLang('actionFailed')}>{text().actionFailed}</p>
			{/if}
			<button type="button" class="so-comments__button" onclick={show} bind:this={retry} lang={textLang('commentsLoad')}>{text().commentsLoad}</button>
			<p class="so-comments__note" lang={textLang('commentsFrom')}>{fill(text().commentsFrom, { provider })}</p>
		</div>
	{/if}
</section>

${REGION_STYLE}`;
}

/** The region as the site runs it: whether its comments wait for consent. */
export const siteCommentRegionSvelte = (state: ProjectState): string =>
  commentRegionSvelte(asksConsent(state.site), false, runsAdvertising(state.site));

/** Each provider the website loads, with its client's file and source (commentServices). */
export function commentClientFiles(state: ProjectState): Array<[file: string, source: string]> {
  return commentServices(state).map(({ provider }) => [commentClientFile(provider), commentClientJs(commentAdapter(provider)!)]);
}
