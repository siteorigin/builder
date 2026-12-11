import type { ProjectState, SiteDoc } from '@shared/types';
import { CONSENT_CHOICE_ATTR, asksConsent, integrationHead } from '@shared/integrations';
import { siteMount } from '@shared/crawler-policy';
import { CONSENT_SLOT_ATTR, CONSENT_SLOT_NAME, headCodeByConsent, headCodeByPlace, siteHeadCode } from '@shared/site-code';
import { sha256Hex } from '@shared/sha256';
import { CONSENT_CHOICE_EVENT, TURNSTILE_BOX_ATTR, showsTurnstile } from './turnstile';
import { formEventsScript } from './form-events';
import { placedWidgets } from './embed';

/**
 * Asking visitors before analytics and marketing load (#1946), for a site that asks (SiteDoc.privacyConsent). The
 * published website's head then holds what may load at once (verification tags, the website's own stylesheets,
 * structured data), and, inert in a <template>, what waits: every integration's tags and the head code's scripts,
 * early connections and stylesheets and fonts from other servers (see headCodeByConsent). A small classic script after it decides, as the head is read, whether the page shows the
 * banner (no choice yet) or the Privacy settings button (a choice made), through one attribute on <html>, so neither
 * shows before the page is drawn, and nothing shows without JavaScript (and nothing loads). Once the visitor accepts,
 * and on every page they open while the choice holds, it adds fresh copies of what waits to the head, after the page
 * has been read, in order: a script that blocks the page in the original loads before the next one runs. Each goes to
 * the end of the head but what may style the page, which goes back where it stood, before its slot, so the head
 * code's later styles and the website's own stylesheets, which follow the head code, still win over it.
 *
 * The banner and the button are the layout's own markup, prerendered on every page in that page's language (visitor
 * text), so a page served as plain HTML has them too; the script answers their clicks wherever they are. A choice is
 * remembered for 180 days under the project's own key (and its published path), with a fingerprint of what waits: adding an analytics service,
 * or changing one, asks again. Opened again from its button, the banner shows the choice in force and closes without
 * changing it. Withdrawing consent tells the Google tag every consent signal is denied and Microsoft Clarity no, opts
 * PostHog out and forgets the ID it kept (consentDenials), expires the cookies its integrations set (Integration.cookies) and reloads the page, so what loaded
 * stops. The editor's preview has
 * none of it, as it has no integrations or head code.
 */

/** The <template> that holds what waits for consent. */
export const CONSENT_TEMPLATE_ID = 'so-consent-tags';
/** The attribute on <html> that says what the page shows: the banner ("choose") or the Privacy settings button ("saved"). */
export const CONSENT_UI_ATTR = 'data-so-consent-ui';
/** How long a choice is remembered, in days, from when it was made. */
export const CONSENT_DAYS = 180;

/**
 * Whether the published website shows the banner: the site asks, and something waits for the visitor's consent, in the
 * head, as a form's Turnstile check (./turnstile), or as an embedded widget (#5511, ./embed), which read the choice
 * themselves.
 */
export const showsConsent = (state: ProjectState): boolean =>
  asksConsent(state.site) && (publishedHeadParts(state.site).waits !== '' || showsTurnstile(state) || widgetHosts(state).length > 0);

/** The sites the site's embedded widgets load their scripts from (#5511), each once, in a fixed order. */
export const widgetHosts = (state: ProjectState): string[] =>
  [...new Set([...placedWidgets(state).values()].flatMap((s) => s.widget?.hosts ?? []))].sort();

/** The visitor text only the banner and its button say. */
export const CONSENT_KEYS = ['consentTitle', 'consentMessage', 'consentAccept', 'consentReject', 'consentSettings', 'consentClose'];

/**
 * Where the browser remembers a visitor's choice: one key per project and the path it is published under, so a
 * choice made on a staging copy of the site at another path of the same origin never answers for the live one.
 */
export const consentStorageKey = (state: ProjectState): string => `so-consent:${state.manifest.projectId}:${siteMount(state.site)}`;

/**
 * What the published website adds to every page's <head>: what loads at once, and what waits for the visitor's consent
 * (nothing, for a site that does not ask); and what it adds at the start of every page's body: the head code's
 * <noscript> fallbacks with an image or frame in them (see headCodeByPlace), on a site that does not ask: on one that
 * does they are left out (see headCodeByConsent). Head code that does not pass its check, or an integration whose settings cannot be
 * used, is in none of them.
 */
export function publishedHeadParts(site: SiteDoc): { now: string; waits: string; body: string } {
  // The services' tags, then what tells them of each form sent, which needs them (./form-events).
  const integrations = [integrationHead(site), formEventsScript(site)].filter(Boolean).join('\n');
  if (!asksConsent(site)) {
    const code = headCodeByPlace(siteHeadCode(site));
    return { now: [integrations, code.head].filter(Boolean).join('\n'), waits: '', body: code.body };
  }
  const code = headCodeByConsent(siteHeadCode(site));
  return { now: code.now, waits: [integrations, code.waits].filter(Boolean).join('\n'), body: '' };
}

/**
 * A fingerprint of what waits, so a choice made for other services is asked again. Turnstile counts once, whatever the
 * forms' site keys: a new key is the same service. Embedded widgets count by the sites their scripts load from
 * (`widgets`, widgetHosts): a widget from a new site asks again, another from the same site does not.
 */
export const consentPolicy = (waits: string, turnstile = false, widgets: readonly string[] = []): string =>
  sha256Hex(
    `${waits}${turnstile ? '\n<!-- Cloudflare Turnstile -->' : ''}${widgets.length ? `\n<!-- Widgets: ${widgets.join(' ')} -->` : ''}`
  ).slice(0, 16);

/** A string literal that is safe inside an inline <script>, whatever it holds. */
const scriptString = (s: string) =>
  JSON.stringify(s).replace(/[<\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

/**
 * The classic script that runs the choice, placed right after the <template> (see the file's comment). It listens
 * for the page's whole life: clicks on the banner's and the button's controls, another tab changing the choice
 * (storage), and a page coming back from the back-forward cache (pageshow), which a withdrawal made meanwhile reloads.
 * What waits is added as the page would have run it: the scripts that block the page in their order, then the deferred
 * ones and modules in theirs, with async ones left to run when they arrive. A withdrawal the browser will not store is
 * kept in a cookie that only ever says no, so no page of the site takes an earlier yes for an answer. A withdrawal
 * expires the cookies named by `cookies`, the integrations' own (integrationCookies), and no others. A page whose
 * trackers run tells each service with consent signals no (`denials`, see consentDenials: the Google tag's, straight
 * onto Google's queue whatever the page's other code made of its gtag(), Microsoft Clarity's and PostHog's) before a withdrawal,
 * or a choice cleared elsewhere, reloads it.
 */
export function consentScript(key: string, policy: string, cookies: string, denials: readonly string[] = []): string {
  return `<script>(() => {
	const d = document, root = d.documentElement, KEY = ${scriptString(key)}, POLICY = ${scriptString(policy)}, DAYS = ${CONSENT_DAYS};
	const mark = Symbol.for('so-consent');
	if (d[mark]) return;
	d[mark] = true;
	// The scripts a browser runs (HTML's JavaScript types, and modules); anything else is data, with nothing to wait for.
	const RUNS = /^(?:module|(?:text|application)\\/(?:x-)?(?:javascript|ecmascript)|text\\/javascript1\\.[0-5]|text\\/(?:jscript|livescript))$/;
	// A no the browser would not store: kept in a cookie of its own, which only ever says no.
	const NO = encodeURIComponent(KEY) + '=reject';
	// A page that may not use cookies (a sandboxed frame) has none of its own to read or write.
	const cookie = (value) => {
		try {
			if (value) d.cookie = value;
			return d.cookie;
		} catch {
			return '';
		}
	};
	const refusedHere = () => cookie().split('; ').includes(NO);
	// The choice remembered for what waits now, or null: none, another's, past its time, or storage the browser refuses.
	const read = () => {
		if (refusedHere()) return 'reject';
		try {
			const r = JSON.parse(localStorage.getItem(KEY) || 'null');
			if (r && r.policy === POLICY && r.expires > Date.now() && (r.choice === 'accept' || r.choice === 'reject')) return r.choice;
		} catch {}
		return null;
	};
	let storable = true;
	try { localStorage.getItem(KEY); } catch { storable = false; }
	// A yes this page holds that storage does not (the browser would not write it): only a no from another tab replaces it.
	let memory = false;
	const save = (value) => {
		if (value === 'accept') cookie(NO + '; path=/; max-age=0');
		try {
			localStorage.setItem(KEY, JSON.stringify({ choice: value, policy: POLICY, expires: Date.now() + DAYS * 864e5 }));
			memory = false;
		} catch {
			memory = value === 'accept';
			// One that cannot be written is never left saying yes.
			try { localStorage.removeItem(KEY); } catch {}
			if (value === 'reject') cookie(NO + '; path=/; max-age=' + DAYS * 86400 + '; samesite=lax');
		}
	};
	// The cookies of the services this site loads (integrationCookies): a withdrawal expires those this page can see
	// wherever they may have been set, on the host or a domain above it, at the root or along the page's path, so none is
	// sent once the page reloads. A site whose services set none touches none: a like name is another app's.
	const TRACKED = ${cookies ? `new RegExp(${scriptString(`^(?:${cookies})$`)})` : 'null'};
	const forget = () => {
		if (!TRACKED) return;
		const names = new Set(cookie().split('; ').map((c) => c.split('=')[0]).filter((n) => TRACKED.test(n)));
		if (!names.size) return;
		const paths = ['/'], domains = [''], parts = location.hostname.split('.');
		let at = '';
		for (const segment of location.pathname.split('/').filter(Boolean)) paths.push((at += '/' + segment), at + '/');
		for (let i = 0; i < parts.length - 1; i++) domains.push('; domain=' + parts.slice(i).join('.'));
		for (const name of names) for (const path of paths) for (const domain of domains) cookie(name + '=; path=' + path + domain + '; max-age=0');
	};
	// What the services with consent signals hear when the visitor's yes no longer holds, before the page reloads: each
	// on its own, and nothing the page's other code did to them ever keeps the withdrawal from going ahead.
	const deny = ${denials.length ? `() => {${denials.map((statement) => `\n\t\ttry {\n\t\t\t${statement}\n\t\t} catch {}`).join('')}\n\t}` : '() => {}'};
	let choice = read(), started = false, reopened = false, opener = null;
	// What a form's Turnstile check goes by: the choice, on <html>, and word of each change to it.
	const tell = () => {
		if (root.getAttribute(${scriptString(CONSENT_CHOICE_ATTR)}) === choice) return;
		choice ? root.setAttribute(${scriptString(CONSENT_CHOICE_ATTR)}, choice) : root.removeAttribute(${scriptString(CONSENT_CHOICE_ATTR)});
		// The prototype method: a form named "dispatchEvent" on the page would outweigh the document's own.
		EventTarget.prototype.dispatchEvent.call(d, new Event(${scriptString(CONSENT_CHOICE_EVENT)}));
	};
	// Where focus goes back to: the form or widget that opened the banner while it is there, else the Privacy settings button.
	const back = () => (opener?.isConnected ? opener : d.querySelector('[data-so-consent="settings"]'));
	const show = (ui) => {
		tell();
		root.setAttribute(${scriptString(CONSENT_UI_ATTR)}, ui);
		// Opened again, the banner says which answer holds, and can close without a new one.
		const again = reopened && ui === 'choose';
		for (const answer of ['accept', 'reject']) {
			const button = d.querySelector('[data-so-consent="' + answer + '"]');
			if (again) button?.setAttribute('aria-pressed', String(choice === answer));
			else button?.removeAttribute('aria-pressed');
		}
		const close = d.querySelector('[data-so-consent="close"]');
		if (close) close.hidden = !again;
	};
	show(choice ? 'saved' : 'choose');
	// A fresh element like the held one; \`listen\` hears its load first, before any handler it carries can stop the event.
	const copy = (source, listen) => {
		const el = d.createElement(source.localName);
		listen?.(el);
		for (const a of source.attributes) el.setAttribute(a.name, a.value);
		if (source.localName === 'script' || source.localName === 'style') el.textContent = source.textContent;
		return el;
	};
	// A script's type as the browser reads it: an empty or missing one is JavaScript, a language attribute stands in for a
	// missing one, and one of nothing but spaces is no type it runs.
	const typeOf = (source) => {
		const type = source.getAttribute('type'), language = source.getAttribute('language');
		// One with spaces around it is run by some browsers and not others: it is never waited for.
		return (type !== null ? (type === '' ? 'text/javascript' : type === type.trim() ? type : '-') : language ? 'text/' + language : 'text/javascript').toLowerCase();
	};
	// Adds what waits once the page has been read, and only while the visitor still accepts, as the page would have run
	// it. External scripts added with async off run in the order they are added, each fetched at once; anything else
	// (an inline script, which runs as it is added, a link, an inline module, which some browsers run apart from that
	// order) waits until the scripts added before it have run. The deferred scripts and modules come after the rest.
	const start = async () => {
		if (storable && !memory) {
			const now = read();
			if (now !== choice) {
				reopened = false;
				show((choice = now) ? 'saved' : 'choose');
			}
		}
		if (started || choice !== 'accept') return;
		started = true;
		const held = d.getElementById(${scriptString(CONSENT_TEMPLATE_ID)});
		let ordered = [];
		// The stylesheets still loading that a script after them would wait for in the page, so it does here too, though
		// never for good: some the browser skips say nothing at all.
		const SHEET_WAIT = 10000;
		let sheets = [];
		const stylesPage = (el) => el.localName === 'link' && /(?:^|\\s)stylesheet(?:\\s|$)/i.test(el.rel) && !/(?:^|\\s)alternate(?:\\s|$)/i.test(el.rel) && /^(?:text\\/css)?$/i.test(el.type) && !!el.getAttribute('href') && !el.hasAttribute('disabled') && !el.title && (!el.media || matchMedia(el.media).matches);
		// Adds an external script to the browser's ordered list, keeping the promise of its having run.
		const inOrder = (source) => {
			let el;
			ordered.push(new Promise((done) => (el = copy(source, (e) => (e.addEventListener('load', done, { once: true }), e.addEventListener('error', done, { once: true }))))));
			el.async = false;
			d.head.append(el);
		};
		// Adds anything else once the scripts before it have run, and only while the visitor still accepts: a module not
		// marked async joins the ordered list, so what comes after it waits for it.
		const after = async (source) => {
			await Promise.all(ordered);
			ordered = [];
			if (choice !== 'accept') return;
			let loaded;
			const el = copy(source, stylesPage(source) ? (e) => (loaded = new Promise((done) => (e.addEventListener('load', done, { once: true }), e.addEventListener('error', done, { once: true }), setTimeout(done, SHEET_WAIT)))) : undefined);
			if (loaded) sheets.push(loaded);
			if (source.localName === 'script' && !source.hasAttribute('async')) el.async = false;
			// What kept its place goes back to it, so the styles after it still win.
			const at = source.getAttribute(${scriptString(CONSENT_SLOT_ATTR)});
			const slot = at === null ? null : d.querySelector('meta[name="${CONSENT_SLOT_NAME}"][content="' + Number(at) + '"]');
			slot ? slot.before(el) : d.head.append(el);
		};
		const later = [];
		for (const source of held ? [...held.content.children] : []) {
			if (choice !== 'accept') return;
			if (source.localName !== 'script') {
				await after(source);
				continue;
			}
			const type = typeOf(source);
			const external = source.hasAttribute('src');
			// Deferred scripts and modules not marked async come after the rest; a blocking external script joins the ordered
			// list; anything else (data, a script the browser will not run, an async one, an inline one) follows the scripts
			// before it, as the page reaches it only once they have run.
			const runs = RUNS.test(type) && (type === 'module' || !source.hasAttribute('nomodule'));
			const deferred = runs && !source.hasAttribute('async') && (type === 'module' || (external && source.hasAttribute('defer')));
			// Stylesheets load side by side; only a script the page would stop for waits for those above it.
			if (runs && !deferred && !source.hasAttribute('async')) {
				await Promise.all(sheets);
				sheets = [];
				if (choice !== 'accept') return;
			}
			if (deferred) later.push(source);
			else if (runs && external && !source.hasAttribute('async')) inOrder(source);
			else await after(source);
		}
		await Promise.all(sheets);
		for (const source of later) {
			if (choice !== 'accept') return;
			if (source.hasAttribute('src')) inOrder(source);
			else await after(source);
		}
	};
	const begin = () => (d.readyState === 'loading' ? d.addEventListener('DOMContentLoaded', start, { once: true }) : start());
	begin();
	// Back from a withdrawal made from the Privacy settings button: that button has focus again.
	const FOCUS = 'so-consent-focus';
	if (history.state && history.state[FOCUS]) {
		const { [FOCUS]: _, ...rest } = history.state;
		try {
			history.replaceState(rest, '');
		} catch {}
		const focus = () => d.querySelector('[data-so-consent="settings"]')?.focus();
		d.readyState === 'loading' ? d.addEventListener('DOMContentLoaded', focus, { once: true }) : focus();
	}
	d.addEventListener('click', (e) => {
		const control = e.target instanceof Element ? e.target.closest('[data-so-consent]') : null;
		if (!control) return;
		const value = control.getAttribute('data-so-consent');
		// "open" is a form's own button for it, which goes once what it waits for may load.
		if (value === 'settings' || value === 'open') {
			// An embedded widget's own button for it (#5511) has focus back while it is there.
			opener = value === 'open' ? (control.closest('[${TURNSTILE_BOX_ATTR}]') ?? control) : null;
			reopened = true;
			show('choose');
			d.getElementById('so-consent-title')?.focus();
			return;
		}
		if (value === 'close') return close();
		if (value !== 'accept' && value !== 'reject') return;
		// Only a yes taken back clears cookies: a first no leaves alone what another app on this host set.
		const withdrawn = value === 'reject' && (choice === 'accept' || started);
		if (value === 'reject' && started) deny();
		choice = value;
		tell();
		save(value);
		if (withdrawn) forget();
		// What has loaded keeps running until the page goes: reloading it stops it.
		if (value === 'reject' && started) {
			// The browser may refuse to change its history (too many changes at once): the page reloads all the same.
			try {
				if (reopened) history.replaceState({ ...history.state, [FOCUS]: true }, '');
			} catch {}
			return location.reload();
		}
		show('saved');
		begin();
		// Focus goes on from where the banner was: back to the button that opened it, or to the page's content.
		const next = reopened ? back() : d.getElementById('main');
		if (next && !reopened && !next.hasAttribute('tabindex')) next.setAttribute('tabindex', '-1');
		next?.focus();
		reopened = false;
	});
	// Closed without a new answer, the banner goes and the choice holds: focus goes back to the button that opened it.
	const close = () => {
		if (!reopened) return;
		reopened = false;
		show(choice ? 'saved' : 'choose');
		back()?.focus();
	};
	d.addEventListener('keydown', (e) => {
		if (e.key === 'Escape' && !e.defaultPrevented && reopened && e.target instanceof Element && e.target.closest('.so-consent')) close();
	});
	// A choice made in another tab, or while this page waited in the back-forward cache, holds here too: a withdrawal
	// reloads a page whose trackers run, and a choice cleared or run out asks again.
	const follow = () => {
		if (!storable) return;
		const now = read();
		if (memory && now !== 'reject') return;
		// Held back at once: nothing still queued is added while the page reloads. A no from another tab takes the yes back
		// here too; a choice cleared or run out only asks again.
		if (started && now !== 'accept') return deny(), (choice = now), tell(), now === 'reject' && forget(), location.reload();
		if (now === choice) return;
		choice = now;
		memory = false;
		reopened = false;
		show(now ? 'saved' : 'choose');
		begin();
	};
	addEventListener('storage', (e) => (e.key === KEY || e.key === null) && follow());
	addEventListener('pageshow', (e) => e.persisted && follow());
	// A tab coming into view may not have heard another's storage yet: read it before anything held for then is sent.
	d.addEventListener('visibilitychange', () => d.visibilityState === 'visible' && follow());
})();</script>`;
}

/**
 * The banner, first after the skip link and in the page's flow (never over its content), and the button that opens it
 * again, after the footer: Svelte markup for the layout, in the page's language. Both stay hidden until the script says
 * which shows (CONSENT_CSS).
 */
export const CONSENT_BANNER = `<section class="so-consent" aria-labelledby="so-consent-title" data-search-ignore>
	<div class="so-consent__inner">
		<h2 class="so-consent__title" id="so-consent-title" tabindex="-1" lang={textLang('consentTitle')}>{text().consentTitle}</h2>
		<p class="so-consent__message" lang={textLang('consentMessage')}>{text().consentMessage}</p>
		<div class="so-consent__actions">
			<button type="button" class="so-consent__choice" data-so-consent="accept" lang={textLang('consentAccept')}>{text().consentAccept}</button>
			<button type="button" class="so-consent__choice" data-so-consent="reject" lang={textLang('consentReject')}>{text().consentReject}</button>
			<button type="button" class="so-consent__close" data-so-consent="close" hidden lang={textLang('consentClose')}>{text().consentClose}</button>
		</div>
	</div>
</section>`;
export const CONSENT_SETTINGS = `<div class="so-consent-settings" data-search-ignore>
	<button type="button" class="so-consent-settings__button" data-so-consent="settings" lang={textLang('consentSettings')}>{text().consentSettings}</button>
</div>`;

/**
 * The banner's and the button's rules, appended to site.css on a site that asks. Accept and Reject look the same,
 * with the site's buttons' colours, until the banner is opened again: the answer in force then carries a ring and an
 * underline (the underline holds in forced colours), at the same size. The theme's focus ring shows on all of them.
 * Print leaves both out.
 */
export const CONSENT_CSS = `/* The consent banner and the Privacy settings button (Site settings > Integrations and code > Integrations), shown as the head's script says. */
.so-consent, .so-consent-settings { display: none; }
html[${CONSENT_UI_ATTR}="choose"] .so-consent { display: block; }
html[${CONSENT_UI_ATTR}="saved"] .so-consent-settings { display: block; }
:where(.so-consent) { border-block-end: 1px solid var(--so-color-border, color-mix(in srgb, currentColor 20%, transparent)); background: var(--so-color-background, Canvas); color: var(--so-color-text, CanvasText); }
:where(.so-consent__inner) { display: flex; flex-wrap: wrap; align-items: center; gap: var(--so-space-sm, 0.75rem) var(--so-space-md, 1rem); max-width: 72rem; margin-inline: auto; padding: var(--so-space-md, 1rem); }
:where(.so-consent__title) { flex: 1 0 100%; margin: 0; font-size: 1.0625rem; line-height: 1.3; }
:where(.so-consent__title:focus) { outline: none; }
:where(.so-consent__message) { flex: 1 1 28rem; margin: 0; max-width: 60ch; }
:where(.so-consent__actions) { display: flex; flex-wrap: wrap; gap: var(--so-space-xs, 0.5rem); }
:where(.so-consent__choice) { min-width: 8rem; min-height: 44px; padding: 0.5rem 1.25rem; border: 1px solid transparent; border-radius: var(--so-radius-md, 8px); background: var(--so-btn-bg, var(--so-color-text, CanvasText)); color: var(--so-btn-fg, var(--so-color-background, Canvas)); font: inherit; font-weight: 600; cursor: pointer; }
:where(.so-consent__choice:hover) { background: var(--so-btn-bg-hover, var(--so-btn-bg, var(--so-color-text, CanvasText))); }
:where(.so-consent__choice[aria-pressed="true"]) { box-shadow: 0 0 0 2px var(--so-color-background, Canvas), 0 0 0 4px var(--so-btn-bg, var(--so-color-text, CanvasText)); text-decoration: underline; text-decoration-thickness: 2px; text-underline-offset: 0.25em; }
:where(.so-consent__close) { min-height: 44px; padding: 0.5rem 0.75rem; border: 0; background: none; color: inherit; font: inherit; text-decoration: underline; text-underline-offset: 0.2em; cursor: pointer; }
.so-consent__close[hidden] { display: none; }
:where(.so-consent__choice:focus-visible, .so-consent__close:focus-visible, .so-consent-settings__button:focus-visible) { outline: 2px solid var(--so-color-focus, Highlight); outline-offset: 2px; }
:where(.so-consent-settings) { padding: var(--so-space-sm, 0.75rem) var(--so-space-md, 1rem); text-align: center; }
:where(.so-consent-settings__button) { min-height: 44px; padding: 0.5rem 0.75rem; border: 0; background: none; color: inherit; font: inherit; font-size: 0.875rem; text-decoration: underline; text-underline-offset: 0.2em; cursor: pointer; }
@media print { .so-consent, .so-consent-settings { display: none !important; } }
`;
