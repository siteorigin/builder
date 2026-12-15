import type { ComponentDefinition, InstanceNode, NodeTree, ProjectState } from '@shared/types';
import {
  NEWSLETTER_FORM_FILE,
  NEWSLETTER_PROVIDERS,
  NEWSLETTER_RUNTIME_FILE,
  newsletterBound,
  newsletterDestination,
  newsletterProvidersOf,
  type NewsletterDestination,
  type NewsletterRegistry
} from '@shared/form-contract';
import { CONSENT_PURPOSE_ATTRS, asksConsent } from '@shared/integrations';
import { EMBED_SANDBOX } from '@shared/embed';
import { allTrees } from '@engine/tree';
import { walkRendered } from './checks';
import { derived } from './cache';
import { CONSENT_CHOICE_EVENT } from './turnstile';

/**
 * The website's newsletter runtime (#5775, shared/form-contract.ts NEWSLETTER_RUNTIME_FILE): how a Signup form sends
 * its sign-ups with a newsletter provider (Buttondown, Kit, Mailchimp, MailerLite, Beehiiv), as plain, portable source.
 *
 * - newsletter.js holds every destination the site's forms make with their providers' settings, as data: where the
 *   form sends, the names it posts the visitor's email address and name under, the hidden inputs it needs, and whether
 *   the page may report a sign-up. A form looks its own up by its provider and settings. No provider's code reaches
 *   the website: the editor reads each placed form's settings as it generates the site, with the provider's own
 *   checks, and writes what they make. A setting that makes nothing is not there, so its form is not connected.
 * - NewsletterForm.svelte shows a provider's own form (`provider-form`): a link to its sign-up page, or its form in
 *   the page, framed or put there by the provider's script (MailerLite's, #5777), which loads only once the visitor
 *   presses Show, and on a site that asks for consent not before they accept.
 *
 * A form the browser posts to its provider (`native-post`) is an ordinary HTML form, method POST and the provider's
 * address, which works without JavaScript too: the provider's own page answers the visitor, and the page never learns
 * whether it took the sign-up, so nothing is reported to the site's analytics (generator/form-events.ts). The editor's
 * variant never posts one: the form says what the published site would do instead. Nor does it load a provider's form.
 */

/** A destination's key: its provider, then the text of each of the provider's settings as the form holds it, in order. */
export const newsletterKey = (provider: string, texts: readonly string[]): string => `${provider}\u0000${JSON.stringify(texts)}`;

/** Each definition's own offer, worked out once a walk: the forms whose code takes the runtime's contract. */
function offers(registry: NewsletterRegistry) {
  const known = new Map<ComponentDefinition, boolean>();
  return (def: ComponentDefinition | undefined): def is ComponentDefinition => {
    if (!def) return false;
    let offered = known.get(def);
    if (offered === undefined) known.set(def, (offered = newsletterProvidersOf(def, registry).length > 0));
    return offered;
  };
}

/**
 * Every destination the state's Signup forms make, by key (newsletterKey), in a fixed order: each placement's settings
 * on a page, the header or footer, a collection's layouts and the designs, and each form design's own defaults (what a
 * placement without settings of its own sends with). A form whose settings are bound to the design it is part of sends
 * where each placement of that design says, so then the pages and layouts are walked as they render, and each such
 * form is found with its placement's settings.
 */
export function findNewsletters(
  state: ProjectState,
  registry: NewsletterRegistry = NEWSLETTER_PROVIDERS,
  shown?: InstanceNode
): Array<[string, NewsletterDestination]> {
  const found = new Map<string, NewsletterDestination>();
  if (!registry.providers.length) return [];
  const offering = offers(registry);
  const add = (def: ComponentDefinition, props: Record<string, unknown>) => {
    const made = newsletterDestination(def, props, registry);
    if (!made) return;
    const key = newsletterKey(made.destination.provider, made.texts);
    if (!found.has(key)) found.set(key, made.destination);
  };
  const components = state.components ?? {};
  for (const def of Object.values(components)) if (offering(def)) add(def, {});
  let bound = false;
  for (const { tree } of allTrees(state))
    for (const node of Object.values(tree?.nodes ?? {})) {
      if (node?.kind !== 'instance' || !Object.hasOwn(components, node.definitionId)) continue;
      const def = components[node.definitionId];
      if (!offering(def)) continue;
      const props = (node.props ?? {}) as Record<string, unknown>;
      if (newsletterBound(def, props, registry)) bound = true;
      else add(def, props);
    }
  // Everything a visitor can reach: each loop's content once, whatever its rows, and every state of a component.
  const walk = (tree: NodeTree) =>
    walkRendered(state, tree, { kept: true, loopsOnce: true, everyState: true, code: (def, props) => offering(def) && add(def, props) });
  if (bound)
    for (const { owner, tree } of allTrees(state)) {
      // A design's own tree renders only where it is placed, with that placement's settings.
      if (owner.kind !== 'component') walk(tree);
    }
  // A placement of the state's own shown on its own, with the sample settings Component Studio gives it.
  if (shown) walk({ rootIds: [shown.id], nodes: { [shown.id]: shown } });
  return [...found].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

/** The state's destinations (findNewsletters), worked out once per state of a cached run, with the providers the app ships. */
export const siteNewsletters = (state: ProjectState): Array<[string, NewsletterDestination]> =>
  derived(state, 'newsletters', (s) => findNewsletters(s));

/**
 * The sites the state's providers' own embedded forms load from, each once, in a fixed order: what a site that asks
 * for consent holds back until the visitor's yes (generator/privacy-consent.ts). A provider's own page that the form
 * links to loads nothing into the site, and nor does a form posted to its provider.
 */
export function newsletterEmbedHosts(state: ProjectState, registry: NewsletterRegistry = NEWSLETTER_PROVIDERS): string[] {
  const destinations = registry === NEWSLETTER_PROVIDERS ? siteNewsletters(state) : findNewsletters(state, registry);
  const hosts = destinations.flatMap(([, d]) => (d.mode === 'provider-form' && d.form.kind !== 'hosted' ? [new URL(d.form.url).host] : []));
  return [...new Set(hosts)].sort();
}

/** How a component's code imports the runtime, or its component, however a copy of the form changed the rest of it. */
const READS_RUNTIME = new RegExp(`/runtime/${NEWSLETTER_RUNTIME_FILE.replace('.', '\\.')}['"]`);
const READS_FORM = new RegExp(`/runtime/${NEWSLETTER_FORM_FILE.replace('.', '\\.')}['"]`);
const reads = (state: ProjectState, test: RegExp): boolean =>
  Object.values(state.components).some((def) => !!def && def.kind === 'code' && typeof def.source === 'string' && test.test(def.source));

/** Whether a component of the site imports the newsletter runtime, so the website needs it. */
export const readsNewsletter = (state: ProjectState): boolean => reads(state, READS_RUNTIME) || reads(state, READS_FORM);
/** Whether a component of the site imports the provider's form component, so the website needs it. */
export const readsNewsletterForm = (state: ProjectState): boolean => reads(state, READS_FORM);

/**
 * The runtime module, as the website runs it or, with `instrument`, as the editor's preview does: the state's
 * destinations, whether the site asks for consent, and the helpers a form reads them with. Only how a native post goes
 * differs: the website posts it; the editor never does, and says what the website would do instead. A placement `shown`
 * on its own (Component Studio's preview) adds the destinations its sample settings make.
 */
export function newsletterJs(
  state: ProjectState,
  instrument = false,
  registry: NewsletterRegistry = NEWSLETTER_PROVIDERS,
  shown?: InstanceNode
): string {
  const destinations = registry === NEWSLETTER_PROVIDERS && !shown ? siteNewsletters(state) : findNewsletters(state, registry, shown);
  const settings = Object.fromEntries(registry.providers.map((p) => [p.id, p.settings.map((s) => s.prop)]));
  const table = Object.fromEntries(destinations);
  const post = instrument
    ? `/** The editor's preview never posts a sign-up to a provider: the form says what the published site would do instead. */
export function newsletterPost() {
	return null;
}

/** What the editor's preview says in place of posting a sign-up to the provider (\`native-post\`), or ''. */
export function newsletterPreviewNote(destination) {
	if (destination?.mode !== 'native-post') return '';
	let host = '';
	try {
		host = new URL(destination.action).host;
	} catch {
		// Every destination here is a full address: none to name otherwise.
	}
	return 'The published site sends this sign-up to ' + destination.label + (host ? ' at ' + host : '') + ', whose own page then answers the visitor. The editor’s preview doesn’t send it.';
}`
    : `/**
 * How the form posts itself to its provider (\`native-post\`), as any HTML form does: its method and action. Null for any
 * other way of sending, and for no destination.
 */
export function newsletterPost(destination) {
	return destination?.mode === 'native-post' ? { method: 'POST', action: destination.action } : null;
}

/** What the editor's preview says in place of posting a sign-up: nothing, on the published website. */
export function newsletterPreviewNote() {
	return '';
}`;
  return `// Generated by SiteOrigin Studio. Do not edit: changes are overwritten.
// Where the site's Signup forms send their sign-ups with a newsletter provider: every destination the site's forms
// make with their providers' settings, as plain data, which a form looks its own up in. Nothing here sends anything.

/** Each provider's settings, by property, in the order a destination is looked up by them. */
const SETTINGS = ${JSON.stringify(settings)};

/** Each destination, by its provider and the text of each of its settings. */
const DESTINATIONS = ${JSON.stringify(table, null, '\t')};

/** Whether the site asks visitors before other companies' services load: a provider's own embedded form then waits for a yes. */
export const NEWSLETTER_ASKS = ${asksConsent(state.site)};

const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

/**
 * Where a form's newsletter provider takes its sign-ups, from the provider's ID and the form's settings (by property),
 * or null: a form service's ID, or settings that make no destination the site was generated with.
 */
export function newsletterDestination(provider, settings) {
	if (typeof provider !== 'string' || !own(SETTINGS, provider)) return null;
	const texts = [];
	for (const prop of SETTINGS[provider]) {
		const value = settings?.[prop];
		// As the editor read them: a setting not given is empty, and one that isn't text makes no destination.
		if (value != null && typeof value !== 'string') return null;
		texts.push((value ?? '').trim());
	}
	const key = provider + '\\u0000' + JSON.stringify(texts);
	return own(DESTINATIONS, key) ? DESTINATIONS[key] : null;
}

/**
 * The names a form's fields are posted under, by position: the first Email field under the provider's name for an
 * email address, the field sent as "name" under its name for the subscriber's name where it takes one, a field whose key
 * is one the provider reads under another name (a last name's) under that name, and every other field under its own key (\`keys\`, with the fields' \`types\` in the same order). The keys as they are for a provider's
 * own form, or no destination.
 */
export function newsletterNames(destination, keys, types) {
	const names = [...(keys ?? [])];
	if (!destination || destination.mode === 'provider-form') return names;
	const email = [...(types ?? [])].indexOf('email');
	const others = destination.names.others ?? {};
	names.forEach((key, i) => {
		if (i !== email && own(others, key)) names[i] = others[key];
	});
	if (email >= 0) names[email] = destination.names.email;
	const name = destination.names.name ? (keys ?? []).findIndex((key, i) => key === 'name' && i !== email) : -1;
	if (name >= 0) names[name] = destination.names.name;
	return names;
}

${post}

/**
 * Whether the page may report a sign-up the provider took (siteorigin:form-submitted, to the site's analytics): only
 * for a provider the page sends to itself and whose answer it reads (\`fetch\`), and only once that answer, readable,
 * says the provider took it. A native post is answered by the provider's own page, and a provider's own form by the
 * provider, neither of which the page can read: neither is ever reported.
 */
export function newsletterReports(destination, response) {
	return !!destination && destination.mode === 'fetch' && destination.confirmsDelivery === true && !!response && response.type !== 'opaque' && response.ok === true;
}
`;
}

const STYLE = `<style>
	.so-newsletter {
		display: grid;
		grid-column: 1 / -1;
		width: 100%;
		min-width: 0;
	}
	/* The provider's form, as tall as a sign-up form needs unless the theme says otherwise. */
	.so-newsletter iframe {
		display: block;
		width: 100%;
		min-height: var(--so-newsletter-height, 20rem);
		border: 0;
	}
	.so-newsletter__show {
		box-sizing: border-box;
		display: grid;
		gap: 0.25rem;
		justify-items: start;
		width: 100%;
		min-height: 6rem;
		align-content: center;
		padding: 1rem;
		border: 1px solid color-mix(in srgb, currentColor 14%, transparent);
		border-radius: var(--so-radius-lg, 0);
		background: color-mix(in srgb, currentColor 5%, transparent);
		color: inherit;
		font: inherit;
		text-align: start;
	}
	button.so-newsletter__show {
		cursor: pointer;
	}
	.so-newsletter__script {
		min-width: 0;
	}
	.so-newsletter__script:focus {
		outline: none;
	}
	.so-newsletter__show:focus-visible,
	.so-newsletter__consent:focus-visible {
		outline: 2px solid var(--so-color-focus, currentColor);
		outline-offset: 2px;
	}
	.so-newsletter__label {
		font-weight: 600;
	}
	.so-newsletter__note {
		font-size: var(--so-text-small-size, 0.875rem);
		line-height: var(--so-text-small-line-height, 1.5);
	}
	.so-newsletter__consent {
		font: inherit;
		color: inherit;
		text-decoration: underline;
		background: none;
		border: 0;
		padding: 0;
		cursor: pointer;
	}`;

/**
 * How the website shows a MailerLite form (#5777): what MailerLite's two snippets do, written by the site from the
 * account and form they name. MailerLite's script looks for forms once a page load, for one account, and fills only an
 * empty container; but a form can come later (a press on Show, a page opened without a reload). So the script is
 * added for each form in turn, and told to look again by clearing the mark it leaves (`__ml__initialized`): the next
 * form waits until this one is filled, can't be, or is gone, so neither takes the other's account.
 */
const SCRIPT_FORMS = `<script module>
	// MailerLite's script shows the forms it finds on the page as it starts, for one account. Forms come one at a time.
	let turn = Promise.resolve();
	/** The longest a form keeps the next one waiting, in milliseconds. */
	const PATIENCE = 10000;
	/** Puts MailerLite's form in \`into\`, as its embed code does, and returns what takes it away. Calls \`failed\` if none comes. */
	function placeForm(into, src, account, code, failed) {
		let gone = false;
		let finish = () => {};
		turn = turn.then(
			() =>
				new Promise((done) => {
					if (gone) return done();
					const container = document.createElement('div');
					container.className = 'ml-embedded';
					container.dataset.form = code;
					const filled = new MutationObserver(() => finish(true));
					const limit = setTimeout(() => finish(), PATIENCE);
					finish = (came) => {
						filled.disconnect();
						clearTimeout(limit);
						// A script still on its way finds it has started already, and does nothing.
						if (window.ml === queue) window.__ml__initialized = true;
						if (!came) container.remove();
						done();
						if (!came && !gone) failed();
					};
					filled.observe(container, { childList: true });
					into.replaceChildren(container);
					// The queue MailerLite's script reads as it starts, with what it keeps for answers still on their way.
					const queue = (...command) => queue.q.push(command);
					queue.q = [];
					queue.fn = window.ml?.fn;
					window.ml = queue;
					window.ml('account', account);
					// The sign-up form alone: none of the account's pop-ups.
					window.ml('enablePopups', false);
					delete window.__ml__initialized;
					const script = document.createElement('script');
					script.async = true;
					script.onerror = () => finish();
					script.src = src;
					into.append(script);
				})
		);
		return () => {
			gone = true;
			finish();
			into.replaceChildren();
		};
	}
</script>`;

/**
 * A newsletter provider's own sign-up form (`provider-form`), taking the sign-up in place of a Signup form's fields:
 * `<SoNewsletterForm {destination} label={submitLabel} title={heading} class={…} />`. A page of the provider's is a link
 * with the form's own button words and classes (`label`, `class`); an embedded form is framed, as tall as
 * `--so-newsletter-height` (20rem unless set), named `title`, and a form its provider's script puts in the page is as tall
 * as it makes itself. Either loads from the provider's site only once the
 * visitor presses Show (`clickToLoad`, on unless turned off), and on a site that asks for consent not before they
 * accept Analytics; a withdrawn yes takes it away again. Until the page runs, and without scripts, a framed form is a
 * link to it; a script is no page to open, so its form is only named.
 */
export function newsletterFormSvelte(instrument = false): string {
  if (instrument)
    return `<script>
	/**
	 * A newsletter provider's own sign-up form, as the editor shows it: the link to its page as on the site, and for an
	 * embedded form where it will show. Nothing loads from the provider in the editor.
	 */
	let { destination, label = '', title = '', clickToLoad = true, class: className = '' } = $props();
	const form = $derived(destination?.mode === 'provider-form' ? destination.form : null);
	const host = $derived(hostOf(form?.url));
	function hostOf(url) {
		try {
			return new URL(url).host;
		} catch {
			return '';
		}
	}
</script>

{#if form?.kind === 'hosted'}
	<a class={className} href={form.url}>{label}</a>
{:else if form}
	<div class={['so-newsletter', 'so-newsletter--editor', className]} data-so-editor-only="">
		<p class="so-newsletter__show"><span class="so-newsletter__note">{destination.label}’s sign-up form loads from {host} here on your published site. The editor doesn’t load it.</span></p>
	</div>
{/if}

${STYLE}
	.so-newsletter__show {
		border-style: dashed;
		margin: 0;
	}
</style>
`;
  return `${SCRIPT_FORMS}

<script>
	/**
	 * A newsletter provider's own sign-up form: a link to the provider's page, or its form shown here, in a frame or by the
	 * provider's script, which loads only once the visitor presses Show (unless clickToLoad is off) and, on a site that asks for consent, once they accept.
	 * The site never learns whether the provider took a sign-up, so it reports none.
	 */
	import { onMount, tick, untrack } from 'svelte';
	import { NEWSLETTER_ASKS } from './${NEWSLETTER_RUNTIME_FILE}';
	import { fill, visitorText } from './visitor-text.js';

	let { destination, label = '', title = '', clickToLoad = true, class: className = '' } = $props();
	// The words around the frame, in the language of the page.
	const text = visitorText();
	const form = $derived(destination?.mode === 'provider-form' ? destination.form : null);
	const host = $derived(hostOf(form?.url));
	const name = $derived(String(title ?? '').trim() || fill(text().embedFrom, { host }));
	// The frame is added in the browser, once the visitor may load it. One listener for the visitor's choice, for the
	// form's life.
	let mounted = $state(false);
	let consented = $state(!NEWSLETTER_ASKS);
	onMount(() => {
		mounted = true;
		if (!NEWSLETTER_ASKS) return;
		const heard = () => {
			consented = document.documentElement.getAttribute('${CONSENT_PURPOSE_ATTRS.analytics}') === 'accept';
			// A withdrawn yes forgets the press, so a later yes never loads the form unasked.
			if (!consented) shown = '';
		};
		heard();
		document.addEventListener('${CONSENT_CHOICE_EVENT}', heard);
		return () => document.removeEventListener('${CONSENT_CHOICE_EVENT}', heard);
	});
	/** What the form is: its address, and the account and form a provider's script shows, which share one address. */
	const showing = $derived(form ? [form.url, ...Object.values(form.data ?? {})].join(' ') : '');
	/** The form the visitor pressed Show for: another one shows its own button again. */
	let shown = $state('');
	let frame = $state();
	let box = $state();
	/** The form that never came (a blocked script, say): its Show button is back, to try again. */
	let failed = $state('');
	$effect.pre(() => {
		if (shown && shown !== showing) shown = '';
	});
	const loads = $derived(mounted && consented && !!form && failed !== showing && (!clickToLoad || shown === showing));
	async function show() {
		failed = '';
		shown = showing;
		await tick();
		(frame ?? box)?.focus();
	}
	// A form its provider's script puts here, once it may load.
	$effect(() => {
		// Placed anew only for another form, not for the same one passed again.
		const made = box && showing ? untrack(() => form) : null;
		if (made?.kind === 'script') return placeForm(box, made.url, made.data.account, made.data.form, () => (failed = showing));
	});
	function hostOf(url) {
		try {
			return new URL(url).host;
		} catch {
			return '';
		}
	}
</script>

{#if form?.kind === 'hosted'}
	<a class={className} href={form.url}>{label}</a>
{:else if form}
	<div class={['so-newsletter', className]}>
		{#if loads && form.kind === 'script'}
			<div class="so-newsletter__script" tabindex="-1" role="region" aria-label={name} bind:this={box}></div>
		{:else if loads}
			<iframe bind:this={frame} src={form.url} title={name} sandbox="${EMBED_SANDBOX}" loading="lazy" referrerpolicy="strict-origin-when-cross-origin"></iframe>
		{:else if mounted && !consented}
			<!-- On a site that asks, the form waits for the visitor's yes, which the Privacy settings button asks for. -->
			<div class="so-newsletter__show">
				<span class="so-newsletter__note">{fill(text().embedConsent, { host })}</span>
				<button type="button" class="so-newsletter__consent" data-so-consent="open">{text().consentSettings}</button>
			</div>
		{:else if mounted}
			<button type="button" class="so-newsletter__show" onclick={show}>
				<span class="so-newsletter__label">{text().embedShow}</span>
				<span class="so-newsletter__note">{fill(text().embedLoads, { host })}</span>
			</button>
		{:else if form.kind === 'script'}
			<!-- Until the page's script runs, the form's name: the provider's script is no page to link to. -->
			<div class="so-newsletter__show"><span class="so-newsletter__label">{name}</span></div>
		{:else}
			<!-- Until the page's script runs (or without it), the provider's form on its own site. -->
			<a class="so-newsletter__show" href={form.url} rel="noopener">{fill(text().embedOpen, { host })}</a>
		{/if}
	</div>
{/if}

${STYLE}
</style>
`;
}
