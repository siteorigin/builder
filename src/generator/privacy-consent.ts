import type { ProjectState, SiteDoc } from '@shared/types';
import {
  CONSENT_PURPOSES,
  CONSENT_PURPOSE_ATTRS,
  asksConsent,
  consentDenials,
  consentPurposes,
  integrationCookies,
  integrationSessionKeys,
  integrationHead,
  purposeIntegrations,
  runsAdvertising,
  type ConsentPurpose
} from '@shared/integrations';
import { siteMount } from '@shared/crawler-policy';
import { CONSENT_SLOT_ATTR, CONSENT_SLOT_NAME, headCodeByConsent, headCodeByPlace, siteHeadCode } from '@shared/site-code';
import { sha256Hex } from '@shared/sha256';
import { CONSENT_CHOICE_EVENT, TURNSTILE_BOX_ATTR, showsTurnstile } from './turnstile';
import { formEventsScript } from './form-events';
import { placedWidgets, siteBookingHosts } from './embed';
import { newsletterEmbedHosts } from './newsletter';
import { commentAdapter } from '@shared/comments';
import { COMMENTS_ATTR, commentConsentHosts, commentServices } from './comments';

/**
 * Asking visitors before analytics and marketing load (#1946), for a site that asks (SiteDoc.privacyConsent). The
 * published website's head then holds what may load at once (verification tags, the website's own stylesheets,
 * structured data), and, inert in a <template> for each purpose the visitor answers (#5774), what waits: for Analytics,
 * every integration's tags but advertising's, and the head code's scripts, early connections and stylesheets and fonts
 * from other servers (see headCodeByConsent); for Marketing, the advertising integrations' tags. A small classic script
 * after them decides, as the head is read, whether the page shows the banner (a purpose without an answer) or the
 * Privacy settings button (each answered), through one attribute on <html>, so neither shows before the page is drawn,
 * and nothing shows without JavaScript (and nothing loads). Once the visitor accepts a purpose, and on every page they
 * open while that answer holds, it adds fresh copies of what waits for it to the head, after the page has been read, in
 * order: a script that blocks the page in the original loads before the next one runs. Each goes to the end of the head
 * but what may style the page, which goes back where it stood, before its slot, so the head code's later styles and the
 * website's own stylesheets, which follow the head code, still win over it.
 *
 * The banner and the button are the layout's own markup, prerendered on every page in that page's language (visitor
 * text), so a page served as plain HTML has them too; the script answers their clicks wherever they are.
 *
 * The visitor answers for each purpose the site asks about (consentPurposes, #5766): Analytics alone on most sites,
 * with the banner's Accept and Reject; Analytics and Marketing on a site with an advertising service, each a box to
 * tick, with Accept all, Reject all and Save choices. What waits for a purpose runs on its yes alone, whatever the
 * visitor says to the other, or before they say it. Turnstile's check and embedded widgets go by Analytics. Each answer is
 * remembered for 180 days under the project's own key (and its published path), with a fingerprint of what waits for
 * its purpose (consentPolicies): adding an analytics service, or changing one, asks again about Analytics, and adding
 * an advertising service asks about Marketing while Analytics's answer holds. Opened again from its button, the
 * banner shows the choice in force and closes without changing it.
 *
 * Withdrawing a purpose tells its services no (the Google tag its consent signals are denied, Microsoft Clarity no;
 * PostHog is opted out and the ID it kept forgotten: consentDenials), expires the cookies its integrations set
 * (Integration.cookies), and reloads the page, so what loaded for it stops: no script can be unloaded, and a denied
 * Google tag still sends pings without cookies. The page then loads what waits for the other purpose alone, whose answer
 * and cookies stay. The editor's preview has none of it, as it has no integrations or head code.
 */

/** The <template> that holds what waits for each purpose. */
export const CONSENT_TEMPLATE_IDS: Readonly<Record<ConsentPurpose, string>> = {
  analytics: 'so-consent-tags',
  marketing: 'so-consent-tags-marketing'
};
/** The attribute on <html> that says what the page shows: the banner ("choose") or the Privacy settings button ("saved"). */
export const CONSENT_UI_ATTR = 'data-so-consent-ui';
/** How long a choice is remembered, in days, from when it was made. */
export const CONSENT_DAYS = 180;

/**
 * Whether the published website shows the banner: the site asks, and something waits for the visitor's consent, in the
 * head, as a form's Turnstile check (./turnstile), as an embedded widget (#5511) or booking calendar (#5769, ./embed), as
 * a newsletter provider's own embedded form (#5775, ./newsletter), or as an entry's comments (#5779, ./comments), which
 * read the choice themselves.
 */
export const showsConsent = (state: ProjectState): boolean =>
  asksConsent(state.site) && (CONSENT_PURPOSES.some((p) => publishedHeadParts(state.site).waits[p] !== '') || goesByAnalytics(state));

/** The sites the site's newsletter providers' own embedded forms load from (#5775), each once, in a fixed order (./newsletter). */
export const newsletterHosts = (state: ProjectState): string[] => newsletterEmbedHosts(state);

/**
 * The comment providers the site's entry pages load (#5779), each by its ID and the addresses it loads from, in a fixed
 * order (./comments commentConsentHosts).
 */
export const commentHosts = (state: ProjectState): string[] => commentConsentHosts(state);

/** The sites the site's booking calendars load from (#5769), each once, in a fixed order (./embed bookingHosts). */
export const bookingHosts = (state: ProjectState): string[] => siteBookingHosts(state);

/** The sites the site's embedded widgets load their scripts from (#5511), each once, in a fixed order. */
export const widgetHosts = (state: ProjectState): string[] =>
  [...new Set([...placedWidgets(state).values()].flatMap((s) => s.widget?.hosts ?? []))].sort();

/**
 * Whether anything on the site goes by the visitor's Analytics answer alone: a form's Turnstile check, a widget, a
 * booking calendar, a newsletter provider's own embedded form, or an entry's comments.
 */
export const goesByAnalytics = (state: ProjectState): boolean =>
  showsTurnstile(state) ||
  widgetHosts(state).length > 0 ||
  bookingHosts(state).length > 0 ||
  newsletterHosts(state).length > 0 ||
  commentServices(state).length > 0;

/** The visitor text the banner and its button say on every site that shows them. */
const CONSENT_SHARED_KEYS = ['consentTitle', 'consentMessage', 'consentSettings', 'consentClose'];
/** The visitor text only a banner with one answer says. */
const CONSENT_ONE_ANSWER_KEYS = ['consentAccept', 'consentReject'];
/** The visitor text only a banner with a box for each purpose says. */
export const CONSENT_PURPOSE_KEYS = [
  'consentAnalytics',
  'consentAnalyticsInfo',
  'consentMarketing',
  'consentMarketingInfo',
  'consentAcceptAll',
  'consentRejectAll',
  'consentSave'
];
/** The visitor text only the banner and its button say, whichever the banner. */
export const CONSENT_KEYS = [...CONSENT_SHARED_KEYS, ...CONSENT_ONE_ANSWER_KEYS, ...CONSENT_PURPOSE_KEYS];

/** Whether the site's banner has a box for each purpose (Analytics and Marketing) rather than one answer. */
export const asksPurposes = (state: ProjectState): boolean => showsConsent(state) && runsAdvertising(state.site);

/** The visitor text the site's banner and its button say: none on a site that shows no banner. */
export const consentKeys = (state: ProjectState): string[] =>
  showsConsent(state) ? [...CONSENT_SHARED_KEYS, ...(asksPurposes(state) ? CONSENT_PURPOSE_KEYS : CONSENT_ONE_ANSWER_KEYS)] : [];

/**
 * Where the browser remembers a visitor's choice: one key per project and the path it is published under, so a
 * choice made on a staging copy of the site at another path of the same origin never answers for the live one.
 */
export const consentStorageKey = (state: ProjectState): string => `so-consent:${state.manifest.projectId}:${siteMount(state.site)}`;

/**
 * What the published website adds to every page's <head>: what loads at once, and what waits for the visitor's yes to
 * each purpose (nothing, for a site that does not ask), the head code for Analytics's; and what it adds at the start of every page's body: the head code's
 * <noscript> fallbacks with an image or frame in them (see headCodeByPlace), on a site that does not ask: on one that
 * does they are left out (see headCodeByConsent). Head code that does not pass its check, or an integration whose settings cannot be
 * used, is in none of them.
 */
export function publishedHeadParts(site: SiteDoc): { now: string; waits: Record<ConsentPurpose, string>; body: string } {
  // The services' tags, then what tells them of each form sent, which needs them (./form-events), then the head code.
  const join = (...parts: string[]) => parts.filter(Boolean).join('\n');
  if (!asksConsent(site)) {
    const code = headCodeByPlace(siteHeadCode(site));
    return {
      now: join(integrationHead(site), formEventsScript(site), code.head),
      waits: { analytics: '', marketing: '' },
      body: code.body
    };
  }
  const code = headCodeByConsent(siteHeadCode(site));
  const services = (purpose: ConsentPurpose) => join(integrationHead(site, purpose), formEventsScript(site, purpose));
  return { now: code.now, waits: { analytics: join(services('analytics'), code.waits), marketing: services('marketing') }, body: '' };
}

/**
 * A fingerprint of what waits, so a choice made for other services is asked again. Turnstile counts once, whatever the
 * forms' site keys: a new key is the same service. Embedded widgets count by the sites their scripts load from
 * (`widgets`, widgetHosts): a widget from a new site asks again, another from the same site does not. Booking calendars
 * count the same way, by the sites they load from (`bookings`, bookingHosts), apart from widgets': a calendar from a
 * site a widget already loads from is still a new thing to ask about. So do newsletter providers' own embedded forms
 * (`newsletters`, newsletterHosts), apart from both. Comments count by provider and the addresses each loads from
 * (`comments`, commentHosts): another provider, or a provider at another address, asks again.
 */
export const consentPolicy = (
  waits: string,
  turnstile = false,
  widgets: readonly string[] = [],
  bookings: readonly string[] = [],
  newsletters: readonly string[] = [],
  comments: readonly string[] = []
): string =>
  sha256Hex(
    `${waits}${turnstile ? '\n<!-- Cloudflare Turnstile -->' : ''}${widgets.length ? `\n<!-- Widgets: ${widgets.join(' ')} -->` : ''}${bookings.length ? `\n<!-- Booking calendars: ${bookings.join(' ')} -->` : ''}${newsletters.length ? `\n<!-- Newsletter forms: ${newsletters.join(' ')} -->` : ''}${comments.length ? `\n<!-- Comments: ${comments.join('; ')} -->` : ''}`
  ).slice(0, 16);

/** The fingerprint of what waits for each purpose the site asks about, by purpose (consentPolicies). */
export type ConsentPolicies = { analytics: string } & Partial<Record<ConsentPurpose, string>>;

/**
 * The fingerprint of what waits for each purpose the site asks about (consentPurposes), so an answer holds only while
 * what it was given for is unchanged (consentPolicy): for Analytics, what waits as the site would hold it without its
 * advertising services, with Turnstile's check, the sites of its embedded widgets, booking calendars and newsletter
 * providers' forms, and its entries' comment providers; for Marketing, the advertising services'
 * tags and what tells them of sent forms (a new conversion label is a new fingerprint). Each from the site with only
 * that purpose's integrations, so the Google tag the two share fingerprints apart: adding Google Ads beside Google
 * Analytics asks about Marketing, and leaves the answer for Analytics alone.
 */
export function consentPolicies(state: ProjectState): ConsentPolicies {
  const analytics = consentPolicy(
    publishedHeadParts(purposeIntegrations(state.site, 'analytics')).waits.analytics,
    showsTurnstile(state),
    widgetHosts(state),
    bookingHosts(state),
    newsletterHosts(state),
    commentHosts(state)
  );
  if (!consentPurposes(state.site).includes('marketing')) return { analytics };
  // Comments that carry advertising wait for Marketing too, so adding them asks about it again.
  const ads = commentHosts(state).filter((host) => commentAdapter(host.split(' ')[0])?.advertising);
  const waits = publishedHeadParts(purposeIntegrations(state.site, 'marketing')).waits.marketing;
  return { analytics, marketing: consentPolicy(waits, false, [], [], [], ads) };
}

/** What the consent script needs of each purpose the site asks about (consentScript). */
export interface ConsentPurposeParts {
  /** The fingerprint of what waits for it (consentPolicies). */
  policy: string;
  /** Whether the head holds anything for it, in its <template> (CONSENT_TEMPLATE_IDS). */
  held: boolean;
  /** The names of the cookies its integrations set, as RegExp source, or '' (integrationCookies). */
  cookies: string;
  /** The sessionStorage keys its integrations keep (integrationSessionKeys). */
  sessionKeys: readonly string[];
  /** What its services hear once its yes no longer holds, one script statement each (consentDenials). */
  denials: readonly string[];
}

/**
 * What holds the website back on a site that asks, for every page's <head>: a <template> of what waits for each purpose
 * it asks about, then the script that runs the visitor's answers. Empty on a site that shows no banner.
 */
export function consentHead(state: ProjectState): string {
  if (!showsConsent(state)) return '';
  const { waits } = publishedHeadParts(state.site);
  const policies = consentPolicies(state);
  const asked = consentPurposes(state.site);
  const parts = asked.map((p): [ConsentPurpose, ConsentPurposeParts] => [
    p,
    {
      policy: policies[p]!,
      held: waits[p] !== '',
      cookies: integrationCookies(purposeIntegrations(state.site, p)),
      sessionKeys: integrationSessionKeys(purposeIntegrations(state.site, p)),
      denials: consentDenials(state.site, p)
    }
  ]);
  return [
    ...asked.flatMap((p) => (waits[p] ? [`<template id="${CONSENT_TEMPLATE_IDS[p]}">\n${waits[p]}\n</template>`] : [])),
    consentScript(consentStorageKey(state), Object.fromEntries(parts), goesByAnalytics(state))
  ].join('\n');
}

/** A value as a literal that is safe inside an inline <script>, whatever it holds. */
const scriptValue = (v: unknown) =>
  JSON.stringify(v).replace(/[<\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
/** A string literal that is safe inside an inline <script>, whatever it holds. */
const scriptString = (s: string) => scriptValue(s);

/**
 * The classic script that runs the choice, placed right after the templates (see the file's comment). It listens
 * for the page's whole life: clicks on the banner's and the button's controls, another tab changing the choice
 * (storage), and a page coming back from the back-forward cache (pageshow), which a withdrawal made meanwhile reloads.
 * What waits is added as the page would have run it: the scripts that block the page in their order, then the deferred
 * ones and modules in theirs, with async ones left to run when they arrive.
 *
 * The visitor answers each purpose in `purposes`, and what waits for one runs only while its answer is yes, the two side
 * by side: a slow script of the author's head code never holds up the advertising services' tags. Their answers are kept
 * as one record, `{ analytics, marketing, policy: { analytics, marketing }, expires }`, each answer a boolean beside the
 * fingerprint of what it was given for (`policy`, consentPolicies), so an answer for what waited before holds no more and
 * the banner asks for it again, showing the answers that still hold. A no the browser will not store is kept in a cookie of its purpose's own that only ever says no, with that fingerprint, so no page of the
 * site takes an earlier yes for an answer. Withdrawing a purpose expires the cookies its `cookies` names, its
 * integrations' own (integrationCookies), and no others. A page where what waited for a purpose runs (`held`) tells each
 * of its services with consent signals no (`denials`, see consentDenials: the Google tag's, straight onto Google's queue
 * whatever the page's other code made of its gtag(), Microsoft Clarity's and PostHog's) before a withdrawal, or an
 * answer cleared elsewhere, reloads it; a page where what reads the Analytics answer itself may have loaded (`alone`,
 * goesByAnalytics) reloads too, once that yes no longer holds.
 */
export function consentScript(key: string, purposes: Partial<Record<ConsentPurpose, ConsentPurposeParts>>, alone = false): string {
  const asked = CONSENT_PURPOSES.flatMap((p) => (purposes[p] ? [[p, purposes[p]] as const] : []));
  const policy = Object.fromEntries(asked.map(([p, { policy }]) => [p, policy]));
  const says = Object.fromEntries(asked.map(([p]) => [p, CONSENT_PURPOSE_ATTRS[p]]));
  const held = Object.fromEntries(asked.flatMap(([p, { held }]) => (held ? [[p, CONSENT_TEMPLATE_IDS[p]]] : [])));
  const tracked = asked.flatMap(([p, { cookies }]) => (cookies ? [`${p}: new RegExp(${scriptString(`^(?:${cookies})$`)})`] : []));
  const stored = asked.flatMap(([p, { sessionKeys }]) => (sessionKeys.length ? [`${p}: ${scriptValue(sessionKeys)}`] : []));
  const denials = asked.flatMap(([p, { denials }]) =>
    denials.length ? [`\n\t\t${p}() {${denials.map((s) => `\n\t\t\ttry {\n\t\t\t${s}\n\t\t\t} catch {}`).join('')}\n\t\t}`] : []
  );
  return `<script>(() => {
	const d = document, root = d.documentElement, KEY = ${scriptString(key)}, POLICY = ${scriptValue(policy)}, DAYS = ${CONSENT_DAYS};
	const mark = Symbol.for('so-consent');
	if (d[mark]) return;
	d[mark] = true;
	// The purposes the visitor answers, each with the fingerprint of what waits for it.
	const PURPOSES = Object.keys(POLICY);
	// The scripts a browser runs (HTML's JavaScript types, and modules); anything else is data, with nothing to wait for.
	const RUNS = /^(?:module|(?:text|application)\\/(?:x-)?(?:javascript|ecmascript)|text\\/javascript1\\.[0-5]|text\\/(?:jscript|livescript))$/;
	// A no the browser would not store, for one purpose: kept in a cookie of its own, which only ever says no, and holds the
	// fingerprint of what waited for that purpose then.
	const NO = (purpose) => encodeURIComponent(KEY + ':' + purpose);
	// A page that may not use cookies (a sandboxed frame) has none of its own to read or write.
	const cookie = (value) => {
		try {
			if (value) d.cookie = value;
			return d.cookie;
		} catch {
			return '';
		}
	};
	const refusal = (purpose) => {
		const at = NO(purpose) + '=';
		const found = cookie().split('; ').find((c) => c.startsWith(at));
		return found === undefined ? null : found.slice(at.length);
	};
	// The answer remembered for each purpose: yes (true), no (false), or none (null) when there is none, it was given for
	// what waited before, it has run out, or the browser refuses storage.
	const read = () => {
		let r = null;
		try {
			r = JSON.parse(localStorage.getItem(KEY) || 'null');
		} catch {}
		const live = !!r && typeof r === 'object' && r.expires > Date.now() && !!r.policy && typeof r.policy === 'object';
		const answers = {};
		for (const purpose of PURPOSES) {
			const kept = live && r.policy[purpose] === POLICY[purpose] && typeof r[purpose] === 'boolean' ? r[purpose] : null;
			const no = refusal(purpose);
			// A no kept in a cookie for what waits now is the answer; one for what waited before still outweighs a yes.
			answers[purpose] = no === POLICY[purpose] ? false : no !== null && kept ? null : kept;
		}
		return answers;
	};
	const same = (a, b) => PURPOSES.every((p) => a[p] === b[p]);
	// The record as stored, whatever it says, or null.
	const stored = () => {
		try {
			return localStorage.getItem(KEY);
		} catch {
			return null;
		}
	};
	// What the browser holds for a purpose's answer: the record and its refusal cookie, as they stand.
	const state = (purpose) => JSON.stringify([stored(), refusal(purpose)]);
	// The answers given in this page that the browser would not store, by purpose, each beside what it held then: one holds
	// until something there changes, which is an answer given elsewhere. Any other answer is read as the browser has it.
	let memory = {};
	// Keeps the answers, each yes or no, or none for one cleared or run out elsewhere, which is asked for again; \`given\`
	// names those given in this page. What the record says for what this page leaves unanswered (another version of the
	// site's answers too) stays as it is, but for a yes refused in a cookie; a yes it keeps runs out no later than it did,
	// and so does one this page took from it. A no kept longer asks nothing sooner.
	const save = (answers, given) => {
		memory = {};
		for (const p of PURPOSES) if (answers[p]) cookie(NO(p) + '=; path=/; max-age=0');
		let old = null;
		try {
			old = JSON.parse(stored() || 'null');
		} catch {}
		if (!old || typeof old !== 'object' || !(old.expires > Date.now()) || !old.policy || typeof old.policy !== 'object') old = null;
		const record = { policy: {}, expires: Date.now() + DAYS * 864e5 };
		for (const p of old ? Object.keys(old.policy) : [])
			if (typeof answers[p] !== 'boolean' && (old[p] === false || (old[p] === true && refusal(p) === null))) {
				record[p] = old[p];
				record.policy[p] = old.policy[p];
				if (old[p]) record.expires = Math.min(record.expires, old.expires);
			}
		for (const p of PURPOSES)
			if (answers[p] !== null) {
				record[p] = answers[p];
				record.policy[p] = POLICY[p];
			}
		if (old && PURPOSES.some((p) => answers[p] === true && !given.includes(p))) record.expires = Math.min(record.expires, old.expires);
		const write = () => {
			try {
				localStorage.setItem(KEY, JSON.stringify(record));
				return true;
			} catch {
				return false;
			}
		};
		if (write()) return;
		// One that cannot be written is never left saying yes to what this page says no to: it goes, which every open page
		// hears. A full store may then have room for the new one, which keeps the other purpose's answer; if not, each other
		// no it held is kept as a refusal, for as long as it had.
		if (old && PURPOSES.some((p) => answers[p] === false && old[p] === true)) {
			try {
				localStorage.removeItem(KEY);
			} catch {}
			if (stored() === null) {
				if (write()) return;
				for (const p of Object.keys(old.policy))
					if (old[p] === false && typeof answers[p] !== 'boolean' && refusal(p) === null)
						cookie(NO(p) + '=' + encodeURIComponent(String(old.policy[p])) + '; path=/; max-age=' + Math.floor((old.expires - Date.now()) / 1000) + '; samesite=lax');
			}
		}
		for (const p of PURPOSES) if (answers[p] === false) cookie(NO(p) + '=' + POLICY[p] + '; path=/; max-age=' + DAYS * 86400 + '; samesite=lax');
		// A yes refused in a cookie meanwhile, in another tab whose browser would not store its no either, is that no's: what
		// the browser holds is read first, so one that comes as this is written counts too.
		const kept = given.map((p) => [p, { answer: answers[p], state: state(p) }]);
		memory = Object.fromEntries(kept.filter(([p, { answer }]) => answer !== true || refusal(p) === null));
	};
	// The answers the browser holds now, with this page's that it would not store while nothing there has changed since.
	const fresh = () => {
		const now = read();
		for (const p of Object.keys(memory)) state(p) === memory[p].state ? (now[p] = memory[p].answer) : delete memory[p];
		return now;
	};
	// What a withdrawal leaves in this history entry for the page it reloads, which takes it once: that focus goes back to
	// the Privacy settings button, and, for a minute, the answers the browser would not store, beside what it held then, so
	// the purpose not withdrawn keeps its own. A reload the visitor cancels leaves them there: no later page takes an old
	// yes from it, nor one that an answer given elsewhere since has replaced.
	const LEFT = 'so-consent-left';
	let left = null;
	if (history.state && history.state[LEFT]) {
		const { [LEFT]: found, ...rest } = history.state;
		left = found;
		try {
			history.replaceState(rest, '');
		} catch {}
		if (left.until > Date.now() && left.policy === JSON.stringify(POLICY)) memory = left.memory;
	}
	const reload = (focus) => {
		// The browser may refuse to change its history (too many changes at once): the page reloads all the same.
		try {
			const leave = { focus, memory, policy: JSON.stringify(POLICY), until: Date.now() + 6e4 };
			if (focus || Object.keys(memory).length) history.replaceState({ ...history.state, [LEFT]: leave }, '');
		} catch {}
		location.reload();
	};
	// The cookies of the services this site loads for each purpose (integrationCookies): withdrawing one expires those of
	// its own this page can see wherever they may have been set, on the host or a domain above it, at the root or along the
	// page's path, so none is sent once the page reloads. Services that set none touch none: a like name is another app's.
	const TRACKED = {${tracked.length ? ` ${tracked.join(', ')} ` : ''}};
	// The keys each purpose's services keep in a tab's sessionStorage: this tab's alone, so each tab clears its own.
	const STORED = {${stored.length ? ` ${stored.join(', ')} ` : ''}};
	const unstore = (purposes) => {
		for (const key of purposes.flatMap((p) => STORED[p] || []))
			try {
				sessionStorage.removeItem(key);
			} catch {}
	};
	const forget = (purposes) => {
		unstore(purposes);
		const tracked = purposes.flatMap((p) => TRACKED[p] || []);
		const names = new Set(cookie().split('; ').map((c) => c.split('=')[0]).filter((n) => tracked.some((t) => t.test(n))));
		if (!names.size) return;
		const paths = ['/'], domains = [''], parts = location.hostname.split('.');
		let at = '';
		for (const segment of location.pathname.split('/').filter(Boolean)) paths.push((at += '/' + segment), at + '/');
		for (let i = 0; i < parts.length - 1; i++) domains.push('; domain=' + parts.slice(i).join('.'));
		for (const name of names) for (const path of paths) for (const domain of domains) cookie(name + '=; path=' + path + domain + '; max-age=0');
	};
	// What each purpose's services with consent signals hear when the visitor's yes to it no longer holds, before the page
	// reloads: each on its own, and nothing the page's other code did to them ever keeps the withdrawal from going ahead.
	const DENY = {${denials.length ? `${denials.join(',')}\n\t` : ''}};
	// The template of what waits for each purpose, where the site has any, and the purposes whose own has begun to load.
	const HELD = ${scriptValue(held)}, started = new Set();
	let choice = fresh(), reopened = false, opener = null;
	// Whether every purpose has an answer.
	const answered = (answers = choice) => PURPOSES.every((p) => answers[p] !== null);
	// Whether what reads the Analytics answer itself (a form's Turnstile check, an embedded widget), on a site with any,
	// may have loaded in this page.
	const ALONE = ${alone};
	let analyticsHeard = false;
	// The purposes something runs for in this page that these answers no longer allow: only a reload stops it.
	const stopped = (answers) => PURPOSES.filter((p) => answers[p] !== true && (started.has(p) || (p === 'analytics' && analyticsHeard)));
	// Their services told no, each purpose's own alone; and the purposes told so in this page.
	const ended = new Set();
	const deny = (purposes) => purposes.forEach((p) => started.has(p) && (ended.add(p), DENY[p]?.()));
	// Whether a purpose whose services were told no here, in a page that stayed (the visitor cancelled its reload), is
	// accepted again: what ran cannot start twice in one page, so a fresh one starts it, asked for once.
	const restarts = () => PURPOSES.filter((p) => choice[p] === true && ended.delete(p)).length > 0;
	// What the page's services go by: the answer for each purpose, on <html>, and word of each change to them.
	const SAYS = ${scriptValue(says)};
	const tell = () => {
		let changed = false;
		for (const p of PURPOSES) {
			const value = choice[p] === null ? null : choice[p] ? 'accept' : 'reject';
			if (root.getAttribute(SAYS[p]) === value) continue;
			changed = true;
			value === null ? root.removeAttribute(SAYS[p]) : root.setAttribute(SAYS[p], value);
		}
		if (ALONE && choice.analytics) analyticsHeard = true;
		// The prototype method: a form named "dispatchEvent" on the page would outweigh the document's own.
		if (changed) EventTarget.prototype.dispatchEvent.call(d, new Event(${scriptString(CONSENT_CHOICE_EVENT)}));
	};
	// Where focus goes back to: the form or comment region that opened the banner while it is there, else the Privacy
	// settings button.
	const back = () => (opener?.isConnected ? opener : d.querySelector('[data-so-consent="settings"]'));
	// The purposes whose box the visitor has changed since the banner last showed the answers in force.
	const touched = new Set();
	d.addEventListener('change', (e) => {
		const purpose = e.target instanceof Element ? e.target.getAttribute('data-so-consent-purpose') : null;
		if (purpose) touched.add(purpose);
	});
	// Each box the visitor has not changed, ticked for a yes in force.
	const sync = () => {
		for (const p of PURPOSES) {
			const box = d.querySelector('[data-so-consent-purpose="' + p + '"]');
			if (box && !touched.has(p)) box.checked = choice[p] === true;
		}
	};
	// The banner's controls as the choice in force has them: its boxes, and a banner with one answer, opened again,
	// saying which holds. Opened again, it can close without a new answer.
	const controls = () => {
		const again = reopened && root.getAttribute(${scriptString(CONSENT_UI_ATTR)}) === 'choose';
		for (const answer of ['accept', 'reject']) {
			const button = d.querySelector('[data-so-consent="' + answer + '"]');
			if (again && PURPOSES.length === 1) button?.setAttribute('aria-pressed', String(choice.analytics === (answer === 'accept')));
			else button?.removeAttribute('aria-pressed');
		}
		sync();
		const close = d.querySelector('[data-so-consent="close"]');
		if (close) close.hidden = !again;
	};
	// Shown afresh, the banner's boxes all show the answers in force.
	const show = (ui) => {
		tell();
		root.setAttribute(${scriptString(CONSENT_UI_ATTR)}, ui);
		touched.clear();
		controls();
	};
	show(answered() ? 'saved' : 'choose');
	// The banner comes after this script: its boxes show the answers in force as soon as the page has them, and again once
	// it has been read, but for any the visitor has already changed.
	if (d.readyState === 'loading') {
		const parsed = new MutationObserver(() => PURPOSES.every((p) => d.querySelector('[data-so-consent-purpose="' + p + '"]')) && (parsed.disconnect(), sync()));
		if (PURPOSES.length > 1) parsed.observe(root, { childList: true, subtree: true });
		d.addEventListener('DOMContentLoaded', () => (parsed.disconnect(), controls()), { once: true });
	}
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
	// Puts in force here the answers given in another tab, or none once they are cleared or run out. A page where what
	// they no longer allow may be running is reloaded without it, that purpose's services told no first; any other asks or
	// says which answers hold. Gives back whether the page reloads.
	let lapsed = false;
	const update = () => {
		const now = fresh();
		if (same(now, choice) && !lapsed) return false;
		lapsed = false;
		const stops = stopped(now);
		if (stops.length) {
			// Held back at once: nothing of theirs still queued is added while the page reloads.
			deny(stops);
			// A no takes back what ran, or may have, for its purpose here too; an answer cleared or run out only asks again.
			const refused = PURPOSES.filter((p) => now[p] === false && (started.has(p) || choice[p] === true));
			choice = now;
			tell();
			forget(refused);
			reload(false);
			return true;
		}
		// A yes this tab held, taken back elsewhere before anything of its ran here: what its services kept in this tab's
		// own storage goes too, as only this tab can reach it.
		unstore(PURPOSES.filter((p) => now[p] === false && choice[p] === true));
		choice = now;
		reopened = false;
		show(answered() ? 'saved' : 'choose');
		return false;
	};
	// Adds what waits for a purpose, and only while its answer is still yes, as the page would have run it. External
	// scripts added with async off run in the order they are added, each fetched at once; anything else (an inline script,
	// which runs as it is added, a link, an inline module, which some browsers run apart from that order) waits until the
	// scripts added before it have run. The deferred scripts and modules come after the rest.
	const load = async (purpose) => {
		const held = d.getElementById(HELD[purpose]), allowed = () => choice[purpose] === true;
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
			if (!allowed()) return;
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
			if (!allowed()) return;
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
				if (!allowed()) return;
			}
			if (deferred) later.push(source);
			else if (runs && external && !source.hasAttribute('async')) inOrder(source);
			else await after(source);
		}
		await Promise.all(sheets);
		for (const source of later) {
			if (!allowed()) return;
			if (source.hasAttribute('src')) inOrder(source);
			else await after(source);
		}
	};
	// Starts what waits for each purpose the visitor accepts, once a page and once it has been read, whatever they say to the
	// other.
	const start = () => {
		if (update()) return;
		if (restarts()) return reload(false);
		const ready = PURPOSES.filter((p) => choice[p] === true && HELD[p] && !started.has(p));
		for (const p of ready) started.add(p);
		ready.forEach(load);
	};
	// A yes that runs out while the page is open ends there, never reloading it under a visitor (who may be filling in a
	// form): its services are told no, nothing more is recorded or added for it, and the banner asks again, one already
	// open keeping the boxes they changed. Their answer brings a fresh page where anything ran, and so does coming back to
	// this one.
	const lapse = () => {
		const now = fresh();
		if (same(now, choice)) return watch();
		const stops = stopped(now);
		deny(stops);
		lapsed = stops.length > 0;
		choice = now;
		reopened = false;
		if (root.getAttribute(${scriptString(CONSENT_UI_ATTR)}) !== 'choose') return show(answered() ? 'saved' : 'choose');
		tell();
		controls();
	};
	// Set for the record's end: a timer holds some 24 days at most, and is set again once it fires.
	let ending;
	const watch = () => {
		clearTimeout(ending);
		let time = 0;
		try {
			time = JSON.parse(stored() || 'null').expires - Date.now();
		} catch {}
		if (time > 0) ending = setTimeout(lapse, Math.min(time, 2 ** 31 - 1));
	};
	const begin = () => (watch(), d.readyState === 'loading' ? d.addEventListener('DOMContentLoaded', start, { once: true }) : start());
	begin();
	// Back from a withdrawal made from the Privacy settings button: that button has focus again.
	if (left?.focus) {
		const focus = () => d.querySelector('[data-so-consent="settings"]')?.focus();
		d.readyState === 'loading' ? d.addEventListener('DOMContentLoaded', focus, { once: true }) : focus();
	}
	d.addEventListener('click', (e) => {
		const control = e.target instanceof Element ? e.target.closest('[data-so-consent]') : null;
		if (!control) return;
		const value = control.getAttribute('data-so-consent');
		// "open" is a form's or a comment region's own button for it, which goes once what it waits for may load.
		if (value === 'settings' || value === 'open') {
			opener = value === 'open' ? control.closest('[${TURNSTILE_BOX_ATTR}], [${COMMENTS_ATTR}]') : null;
			reopened = true;
			show('choose');
			d.getElementById('so-consent-title')?.focus();
			return;
		}
		if (value === 'close') return close();
		if (value !== 'accept' && value !== 'reject' && value !== 'save') return;
		// The answers given: yes or no to every purpose; or, saved, each box the visitor changed as it is ticked, and each
		// left alone as it showed the answer in force, or with the answer given in another tab since (none, once that was
		// cleared or ran out, which the banner asks for again).
		const now = fresh();
		const answers = {};
		const given = [];
		for (const p of PURPOSES) {
			if (value !== 'save') answers[p] = value === 'accept';
			else if (touched.has(p)) answers[p] = !!d.querySelector('[data-so-consent-purpose="' + p + '"]')?.checked;
			else answers[p] = now[p] === choice[p] ? choice[p] === true : now[p];
			// An answer taken from another tab is that tab's, and goes with its record.
			if (value !== 'save' || touched.has(p) || now[p] === choice[p]) given.push(p);
		}
		const again = reopened;
		// Only a no to a purpose whose services ran, or may have (here, or in another tab), clears their cookies: a first no
		// leaves alone what another app on this host set, and the other purpose's stay.
		const refused = PURPOSES.filter((p) => answers[p] === false && (started.has(p) || choice[p] === true || now[p] === true));
		// What has loaded keeps running until the page goes: once its yes no longer holds, reloading the page stops it.
		const stops = stopped(answers);
		deny(stops);
		choice = answers;
		tell();
		save(answers, given);
		forget(refused);
		if (restarts() || stops.length) return reload(again);
		// An answer cleared or run out elsewhere is asked for again, while what the others allow loads.
		const complete = answered();
		reopened = again && !complete;
		show(complete ? 'saved' : 'choose');
		begin();
		if (!complete) return;
		// Focus goes on from where the banner was: back to the button that opened it, or to the page's content.
		const next = again ? back() : d.getElementById('main');
		if (next && !again && !next.hasAttribute('tabindex')) next.setAttribute('tabindex', '-1');
		next?.focus();
	});
	// Closed without a new answer, the banner goes and the choice holds, its boxes as they were: focus goes back to the
	// button that opened it.
	const close = () => {
		if (!reopened) return;
		reopened = false;
		show(answered() ? 'saved' : 'choose');
		back()?.focus();
	};
	d.addEventListener('keydown', (e) => {
		if (e.key === 'Escape' && !e.defaultPrevented && reopened && e.target instanceof Element && e.target.closest('.so-consent')) close();
	});
	// A choice made in another tab, or while this page waited in the back-forward cache, holds here too (update): a
	// withdrawal reloads a page whose trackers run, a choice cleared or run out asks again, and a yes starts them.
	const follow = () => update() || begin();
	addEventListener('storage', (e) => (e.key === KEY || e.key === null) && follow());
	// A no another tab's browser would not store is in a cookie, which no storage event tells of: the browser's own word of
	// a cookie changed does, where it has it (on https), and the events below elsewhere. One that leaves the answers as they
	// are (this page's own, a service's) is nothing to follow.
	window.cookieStore?.addEventListener('change', () => same(fresh(), choice) || follow());
	addEventListener('pageshow', (e) => e.persisted && follow());
	// A tab coming into view may not have heard another's storage yet: read it before anything held for then is sent.
	// Heard first of all (on the window, as the event sets out, and before any other page code listens): a page back
	// from the back-forward cache resumes and comes into view before its pageshow, so a withdrawal takes away what it
	// held back (an entry's comments, #5779) before their own code hears the page come back.
	addEventListener('visibilitychange', () => d.visibilityState === 'visible' && follow(), true);
	addEventListener('resume', follow, true);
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
/** One purpose's box on the banner that asks about each (CONSENT_PURPOSES_BANNER), with what it covers. */
const purposeBox = (purpose: ConsentPurpose, label: string, info: string) => `		<div class="so-consent__purpose">
			<input type="checkbox" class="so-consent__check" id="so-consent-${purpose}" data-so-consent-purpose="${purpose}" aria-describedby="so-consent-${purpose}-info" />
			<label class="so-consent__label" for="so-consent-${purpose}" lang={textLang('${label}')}>{text().${label}}</label>
			<p class="so-consent__info" id="so-consent-${purpose}-info" lang={textLang('${info}')}>{text().${info}}</p>
		</div>`;
/**
 * The banner of a site with an advertising service (#5766): a box for Analytics and one for Marketing, neither ticked
 * until the visitor ticks it, then Accept all, Reject all and Save choices, which keeps the boxes as they are, alike.
 */
export const CONSENT_PURPOSES_BANNER = `<section class="so-consent" aria-labelledby="so-consent-title" data-search-ignore>
	<div class="so-consent__inner">
		<h2 class="so-consent__title" id="so-consent-title" tabindex="-1" lang={textLang('consentTitle')}>{text().consentTitle}</h2>
		<p class="so-consent__message" lang={textLang('consentMessage')}>{text().consentMessage}</p>
		<div class="so-consent__purposes">
${purposeBox('analytics', 'consentAnalytics', 'consentAnalyticsInfo')}
${purposeBox('marketing', 'consentMarketing', 'consentMarketingInfo')}
		</div>
		<div class="so-consent__actions">
			<button type="button" class="so-consent__choice" data-so-consent="accept" lang={textLang('consentAcceptAll')}>{text().consentAcceptAll}</button>
			<button type="button" class="so-consent__choice" data-so-consent="reject" lang={textLang('consentRejectAll')}>{text().consentRejectAll}</button>
			<button type="button" class="so-consent__choice" data-so-consent="save" lang={textLang('consentSave')}>{text().consentSave}</button>
			<button type="button" class="so-consent__close" data-so-consent="close" hidden lang={textLang('consentClose')}>{text().consentClose}</button>
		</div>
	</div>
</section>`;
/** The site's banner: one with a box for each purpose on a site with an advertising service, else one answer. */
export const consentBanner = (state: ProjectState): string => (asksPurposes(state) ? CONSENT_PURPOSES_BANNER : CONSENT_BANNER);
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

/**
 * The rules of the banner that asks about each purpose (CONSENT_PURPOSES_BANNER), after CONSENT_CSS on a site that
 * shows it: each box beside its name, with what it covers under the name, each a target of 24 pixels at least.
 */
export const CONSENT_PURPOSES_CSS = `:where(.so-consent__purposes) { flex: 1 0 100%; display: grid; gap: var(--so-space-xs, 0.5rem); max-width: 60ch; }
:where(.so-consent__purpose) { display: grid; grid-template-columns: auto 1fr; align-items: center; column-gap: var(--so-space-xs, 0.5rem); }
:where(.so-consent__check) { width: max(1.5rem, 24px); height: max(1.5rem, 24px); margin: 0; accent-color: var(--so-btn-bg, var(--so-color-text, CanvasText)); cursor: pointer; }
:where(.so-consent__label) { font-weight: 600; cursor: pointer; }
:where(.so-consent__info) { grid-column: 2; margin: 0; font-size: 0.875rem; }
:where(.so-consent__check:focus-visible) { outline: 2px solid var(--so-color-focus, Highlight); outline-offset: 2px; }
`;
