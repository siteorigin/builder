/**
 * Disqus (#5801): hosted comments, mostly for a blog moving from WordPress with its Disqus forum
 * (https://help.disqus.com/en/articles/1717163-using-disqus-on-ajax-sites).
 *
 * Its client adds the forum's `embed.js` once for the page. The script draws into the element with the ID
 * `disqus_thread`, as `window.disqus_config` describes it: the thread's `page.identifier` is the collection's ID and the
 * entry's own, never its address, so a renamed entry keeps its comments. A move to another entry asks Disqus to
 * `DISQUS.reset` with that entry's details, and leaving the comments resets it with nothing to draw. Disqus reads its
 * light or dark palette from the text around it as it draws, so a new palette mounts the comments again.
 *
 * A page runs one forum's script for good, so a move to a collection with another forum reloads the page. Disqus's
 * cookies are on its own domain, out of the website's reach: withdrawing consent stops loading it and reloads the page,
 * and no more.
 */
import type { CommentAdapter } from './comments';

/** A forum's shortname, which names its own subdomain of disqus.com: letters, digits and inner hyphens. */
const SHORTNAME = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

/** A forum's address or the `disqus_shortname` of its embed code. */
const PASTED = /(?<![\w.-])([a-z0-9-]+)\.disqus\.com(?![\w-]|\.\w)|(?<![\w-])(?:disqus_)?shortname\s*[=:]\s*\{?\s*["']([a-z0-9-]+)["']/gi;

/** The shortname out of a pasted address or embed code that names exactly one, or the text as it was. */
function pastedShortname(value: string): string {
  const code = value.replace(/<!--[\s\S]*?(?:-->|$)/g, '');
  const names = new Set([...code.matchAll(PASTED)].map((m) => (m[1] ?? m[2]).toLowerCase()));
  names.delete('www');
  return names.size === 1 ? [...names][0] : value;
}

const CLIENT = `const ID = 'disqus_thread';
/** How long embed.js has to arrive. */
const LOAD_WAIT = 30000;
/** Disqus's codes for the languages whose tag says more than the language. */
const REGIONS = {
	'pt-br': 'pt_BR',
	'zh-tw': 'zh_TW',
	'zh-hk': 'zh_TW',
	'zh-mo': 'zh_TW',
	'zh-hant': 'zh_TW',
	'es-mx': 'es_MX',
	'es-ar': 'es_AR',
	'fr-ca': 'fr_CA'
};
/** Its code for each language otherwise. */
const LANGUAGES = {
	ar: 'ar', bg: 'bg', ca: 'ca', cs: 'cs', da: 'da', de: 'de', el: 'el', en: 'en', es: 'es_ES', et: 'et', fa: 'fa',
	fi: 'fi', fr: 'fr', he: 'he', hi: 'hi', hr: 'hr', hu: 'hu', id: 'id', it: 'it', ja: 'ja', ko: 'ko', lt: 'lt',
	lv: 'lv', nl: 'nl', pl: 'pl', pt: 'pt_PT', ro: 'ro', ru: 'ru', sk: 'sk', sl: 'sl', sr: 'sr', sv: 'sv_SE',
	th: 'th', tr: 'tr', uk: 'uk', vi: 'vi', zh: 'zh'
};

/** Disqus's code for the language of the entry's page, or none, which leaves the forum's own language. */
function languageCode(language) {
	const tag = String(language || '').toLowerCase();
	const [primary, region] = tag.split('-');
	return REGIONS[primary + '-' + region] || LANGUAGES[primary] || '';
}

/** The forum whose embed.js has run on this page: it stays for good. */
let ran = '';
/** The script on its way, with the thread it was added for. */
let loading = null;
/** The thread on the page now: at most one, since an entry page has one comment region. */
let live = null;
/**
 * The one element Disqus draws into, for the life of the page. Disqus goes on working after it is asked to draw and keeps
 * hold of the element, so between entries it waits, empty and hidden, rather than leaving the page.
 */
let box = null;
let park = null;

/** What \`disqus_config\` says of a thread's entry. */
const describe = (context) =>
	function () {
		this.page.url = context.url;
		this.page.identifier = context.thread;
		this.page.title = context.title;
		const language = languageCode(context.language);
		if (language) this.language = language;
	};

/** Takes a script out of the page for good: moved to a document of its own before it runs, it never does. */
function discard(script) {
	script.onload = script.onerror = null;
	document.implementation.createHTMLDocument('').body.append(script);
}

/** Adds the forum's embed.js, which draws the thread as \`window.disqus_config\` describes it. */
function load(thread) {
	const script = document.createElement('script');
	const src = 'https://' + thread.forum + '.disqus.com/embed.js';
	script.src = src;
	script.async = true;
	script.setAttribute('data-timestamp', String(Date.now()));
	const settle = () => {
		if (loading?.script !== script) return;
		clearTimeout(loading.timer);
		loading = null;
		if (typeof window.DISQUS?.reset === 'function') return void (ran = thread.forum);
		discard(script);
		thread.context.failed(new Error('Disqus could not be loaded from ' + src));
	};
	script.onload = script.onerror = settle;
	// A request that never answers ends here too, so the region can offer to try again.
	loading = { script, thread, timer: setTimeout(settle, LOAD_WAIT) };
	document.head.append(script);
}

export function mount(target, context) {
	const forum = String(context.settings.shortname).toLowerCase();
	// A page runs one forum's script for good: another forum's comments need the page afresh.
	if (ran && ran !== forum) {
		// What asked for these comments, a press of Load comments among them, is kept for that page (CommentRegion.svelte).
		try {
			sessionStorage.setItem('so-comments-load', context.thread);
		} catch {
			// A browser that keeps nothing asks for the press again.
		}
		location.reload();
		return { dispose() {} };
	}
	const other = document.getElementById(ID);
	if (other && other !== box) throw new Error('Disqus can’t mount: the page has another element with the ID ' + ID);
	if (!box) {
		box = document.createElement('div');
		box.id = ID;
		// What Disqus draws late, with no thread on the page, goes at once.
		new MutationObserver(() => live || box.replaceChildren()).observe(box, { childList: true });
	}
	target.append(box);
	const thread = { forum, context, config: describe(context), had: Object.hasOwn(window, 'disqus_config'), previous: window.disqus_config };
	live = thread;
	window.disqus_config = thread.config;
	if (ran) window.DISQUS.reset({ reload: true, config: thread.config });
	else load(thread);
	return {
		dispose() {
			if (live !== thread) return;
			live = null;
			if (loading?.thread === thread) {
				clearTimeout(loading.timer);
				discard(loading.script);
				loading = null;
				// It may have run before its load was heard.
				if (typeof window.DISQUS?.reset === 'function') ran = forum;
			}
			if (thread.had) window.disqus_config = thread.previous;
			else delete window.disqus_config;
			if (!ran) return box.remove();
			try {
				// With nothing to load, this takes the last thread away.
				window.DISQUS.reset({});
			} finally {
				box.replaceChildren();
				if (!park) {
					park = document.createElement('div');
					park.hidden = true;
				}
				document.body.append(park);
				park.append(box);
			}
		}
	};
}
`;

export const DISQUS_COMMENTS: CommentAdapter = {
  id: 'disqus',
  name: 'Disqus',
  setup: { label: 'Disqus’s setup guide', url: 'https://help.disqus.com/en/articles/1717112-universal-embed-code' },
  warning:
    'Disqus is a third-party service that tracks your visitors and sets cookies on its own domains, and its free plan can show ads. Consider turning on Ask visitors for consent for this website.',
  handover:
    'Disqus sets third-party cookies on its own domains and tracks the visitors who load its comments. The website cannot delete those cookies, including when a visitor withdraws consent, so say so in the site’s privacy notice. Its comments can carry ads, so a website that asks visitors about Marketing on its own loads them only once they accept that too.',
  advertising: true,
  fields: [
    {
      key: 'shortname',
      label: 'Shortname',
      hint: 'The name of your Disqus site, under General in its settings. You can also paste your embed code here.',
      placeholder: 'my-blog',
      required: true,
      max: 63,
      paste: pastedShortname,
      problem: (v) => (SHORTNAME.test(v) ? null : 'Enter your Disqus shortname: letters, digits and hyphens, or paste your embed code.')
    }
  ],
  origins: ['https://disqus.com', 'https://c.disquscdn.com'],
  domains: ['disqus.com', 'disquscdn.com'],
  settingOrigins: ({ shortname }) => [`https://${shortname.toLowerCase()}.disqus.com`],
  client: CLIENT
};
