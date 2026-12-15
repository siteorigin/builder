/**
 * Giscus (#5798): comments kept in a GitHub repository's Discussions, shown in an iframe from giscus.app
 * (https://github.com/giscus/giscus).
 *
 * Its client runs Giscus's own script, `client.js`, afresh for each entry's thread. The script is made for a page with
 * one thread and no moves between pages, so the client does what it leaves out:
 * - It writes into the first `.giscus` element of the page whenever it runs, and one only taken out of the page still
 *   runs. So a script whose thread goes before it has run is moved to a document of its own, where it never does.
 * - It never takes its message listener away, and an old one answers the next thread's messages too (it would clear an
 *   expired sign-in that the thread on the page then never hears of). So the listener it adds is noted as it runs, and
 *   goes with its thread.
 * - It takes the sign-in GitHub sends a visitor back with out of the address, and the router's own note of the page with
 *   it, after which Back to that page would change the address and show nothing. So the client takes it out first, as
 *   the script would, and keeps the note.
 * The palette is the page's own unless the collection chose a theme: Giscus's `preferred_color_scheme` follows the
 * device, never the site's Light/Dark switch, so it is told `light` or `dark` and moved in place.
 */
import type { CommentAdapter } from './comments';

const ORIGIN = 'https://giscus.app';

/** A repository as GitHub names it: its owner, then its name. */
const REPO = /^[a-z0-9][a-z0-9_-]{0,99}\/(?!\.{1,2}$)[a-z0-9._-]{1,100}$/i;
/** GitHub's ID for a repository, and for a discussion category: `R_…` and `DIC_…`, or the older base64 of their kind. */
const REPO_ID = /^(?:R_[\w-]+|MDEwOlJlcG9zaXRvcnk[\w+/-]+={0,2})$/;
const CATEGORY_ID = /^(?:DIC_[\w-]+|MDE4OkRpc2N1c3Npb25DYXRlZ29y[\w+/-]+={0,2})$/;

/** The theme that follows the page: the client tells Giscus the palette the page is in. */
const FOLLOWS = 'preferred_color_scheme';

const TAG = /<script(?=[\s/])((?:[^>"']|"[^"]*"|'[^']*')*)>/gi;
const ATTRIBUTE = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
const ENTITIES: Record<string, string> = { amp: '&', quot: '"', apos: "'", '#39': "'", lt: '<', gt: '>' };

/** A tag's attributes by name, as a browser reads them: the first of two with one name, and character references read. */
function attributesOf(tag: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const [, name, double, single, bare] of tag.matchAll(ATTRIBUTE)) {
    const key = name.toLowerCase();
    if (out.has(key)) continue;
    const value = double ?? single ?? bare ?? '';
    out.set(
      key,
      value.replace(/&(amp|quot|apos|#39|lt|gt);/g, (_, e: string) => ENTITIES[e])
    );
  }
  return out;
}

/**
 * The settings in Giscus's embed code, or null for text that isn't exactly one of it. What the code leaves out is as
 * Giscus takes it (a mapping by pathname), and a value SiteOrigin Studio doesn't take is kept, so its own setting says
 * so. A `data-term` is left behind: a thread of the entry's own takes its place.
 */
function pastedSettings(value: string): Record<string, string> | null {
  const codes = [...value.replace(/<!--[\s\S]*?(?:-->|$)/g, '').matchAll(TAG)]
    .map((m) => attributesOf(m[1]))
    .filter((a) => /^(?:https?:)?\/\/giscus\.app\/client\.js(?:[?#]|$)/i.test(a.get('src')?.trim() ?? ''));
  if (codes.length !== 1) return null;
  const [code] = codes;
  const settings: Record<string, string> = { mapping: 'pathname' };
  for (const [key, name] of [
    ['repo', 'data-repo'],
    ['repoId', 'data-repo-id'],
    ['category', 'data-category'],
    ['categoryId', 'data-category-id'],
    ['mapping', 'data-mapping'],
    ['strict', 'data-strict'],
    ['reactionsEnabled', 'data-reactions-enabled'],
    ['inputPosition', 'data-input-position'],
    ['theme', 'data-theme']
  ]) {
    const given = code.get(name)?.trim();
    if (given) settings[key] = given;
  }
  return settings.repo ? settings : null;
}

const CLIENT = `const ORIGIN = '${ORIGIN}';
const CLIENT = ORIGIN + '/client.js';
/** How long the script has to arrive and run. */
const LOAD_WAIT = 30000;

/** The languages Giscus shows its comments in, by its own codes, and the ones it names in its own way. */
const LANGUAGES = 'ar be bg ca cs da de en eo es eu fa fr he hu id it ja ko nl pl pt ro ru th tr vi uk uz'.split(' ');
const NAMED = { el: 'gr', km: 'kh', gsw: 'de', sh: 'hbs', hr: 'hbs', bs: 'hbs', sr: 'hbs' };

/** Giscus's code for the language of the entry's page, or none, which leaves it English. */
function languageCode(language) {
	const tag = String(language || '').toLowerCase();
	const [primary] = tag.split('-');
	if (primary === 'zh') return /^zh-(?:hant-)?(?:hk|mo)\\b/.test(tag) ? 'zh-HK' : /^zh-(?:tw|hant)\\b/.test(tag) ? 'zh-TW' : 'zh-CN';
	return LANGUAGES.includes(primary) ? primary : (NAMED[primary] ?? '');
}

/**
 * Keeps the sign-in GitHub sent the visitor back with where Giscus's script looks for it, and takes it out of the
 * address. The script would do both itself, but would drop the router's own state of the page with them.
 */
function keepSession() {
	const url = new URL(location.href);
	const session = url.searchParams.get('giscus');
	if (!session) return;
	localStorage.setItem('giscus-session', JSON.stringify(session));
	url.searchParams.delete('giscus');
	history.replaceState(history.state, '', url);
}

/** Notes the message listeners \`script\` adds to the page as it runs, until what it returns is called: each hears only what \`hears\` says. */
function noteListeners(script, listeners, hears) {
	const own = Object.getOwnPropertyDescriptor(window, 'addEventListener');
	const add = window.addEventListener;
	const noting = function (...args) {
		if (args[0] === 'message' && document.currentScript === script) {
			const listener = args[1];
			args[1] = (event) => hears(event) && listener(event);
			listeners.push(args);
		}
		return add.apply(this ?? window, args);
	};
	window.addEventListener = noting;
	return () => {
		// One set over this since is the page's own, and stays: this one only passes on to what was there.
		if (window.addEventListener !== noting) return;
		if (own) Object.defineProperty(window, 'addEventListener', own);
		else delete window.addEventListener;
	};
}

export function mount(target, context) {
	const { settings } = context;
	const follows = !settings.theme || settings.theme === '${FOLLOWS}';
	const mapping = settings.mapping || 'specific';
	// Its script would show the comments there instead, in place of what is in it.
	if (document.querySelector('.giscus')) throw new Error('Giscus can’t mount: the page has another element with the class giscus');
	keepSession();

	/** The theme the comments are to be in, the one their frame starts in, and the one it was last told. */
	let theme = follows ? context.colorScheme : settings.theme;
	let first = theme;
	let told = theme;
	let frame = null;
	/** Whether the frame has been heard from, so it listens. */
	let ready = false;
	let disposed = false;
	const listeners = [];
	const styled = document.getElementById('giscus-css');

	const box = document.createElement('div');
	box.className = 'giscus';
	const script = document.createElement('script');
	script.src = CLIENT;
	script.async = true;
	script.crossOrigin = 'anonymous';
	const data = {
		repo: settings.repo,
		repoId: settings.repoId,
		category: settings.category,
		categoryId: settings.categoryId,
		mapping,
		// The entry's own ID, which Giscus then finds by its exact hash: GitHub's search by title takes a near match.
		term: mapping === 'specific' ? context.thread : '',
		strict: mapping === 'specific' ? '1' : settings.strict || '0',
		reactionsEnabled: settings.reactionsEnabled || '1',
		emitMetadata: '0',
		inputPosition: settings.inputPosition || 'bottom',
		theme,
		lang: languageCode(context.language),
		loading: 'lazy'
	};
	for (const [key, value] of Object.entries(data)) if (value) script.dataset[key] = value;

	const paint = () => frame.contentWindow?.postMessage({ giscus: { setConfig: { theme } } }, ORIGIN);
	/** Whether a message is this thread's own frame's: the page may show another Giscus of its own. */
	const own = (event) => event.origin === ORIGIN && !!frame && event.source === frame.contentWindow;
	const heard = (event) => {
		if (!own(event) || !event.data?.giscus) return;
		ready = true;
		if (told === theme) return;
		told = theme;
		paint();
	};
	const dispose = () => {
		if (disposed) return;
		disposed = true;
		clearTimeout(timer);
		unnote();
		window.removeEventListener('message', heard);
		for (const [type, listener, options] of listeners.splice(0)) window.removeEventListener(type, listener, options);
		script.onload = script.onerror = null;
		// A script on its way runs wherever its page is, unless it is in another document by then.
		document.implementation.createHTMLDocument('').body.append(script);
		box.remove();
		if (!styled) document.getElementById('giscus-css')?.remove();
	};
	const fail = (error) => {
		if (disposed) return;
		// The region hears of it first, while focus is still where it was.
		context.failed(error);
		dispose();
	};

	const unnote = noteListeners(script, listeners, own);
	// A request that never answers ends here too, so the region can offer to try again.
	const timer = setTimeout(() => fail(new Error('Giscus could not be loaded from ' + CLIENT)), LOAD_WAIT);
	script.onerror = () => fail(new Error('Giscus could not be loaded from ' + CLIENT));
	script.onload = () => {
		clearTimeout(timer);
		unnote();
		frame = box.querySelector('iframe');
		// It stops before it shows anything in a browser that keeps the page's storage from it.
		if (!frame) return fail(new Error('Giscus showed no comments'));
		// Signing out loads the frame again, in the theme it first had.
		frame.addEventListener('load', () => (told = first));
	};
	window.addEventListener('message', heard);
	target.append(box, script);
	return {
		dispose,
		setColorScheme(next) {
			if (!follows || disposed) return;
			theme = next;
			// Not run yet: it starts in this one.
			if (!frame) script.dataset.theme = first = told = next;
			// Left to be told again once the frame is next heard from: one on its way back from a sign-out may not listen yet.
			else if (ready) paint();
		}
	};
}
`;

export const GISCUS_COMMENTS: CommentAdapter = {
  id: 'giscus',
  name: 'Giscus',
  setup: { label: 'Get your embed code from Giscus', url: ORIGIN },
  fill: pastedSettings,
  fields: [
    {
      key: 'repo',
      label: 'Repository',
      hint: 'The public GitHub repository whose Discussions hold the comments. Paste the code Giscus gives you here to fill in every setting.',
      placeholder: 'owner/name',
      required: true,
      max: 201,
      problem: (v) => (REPO.test(v) ? null : 'Enter the repository as owner/name, or paste the whole <script> code Giscus gives you.')
    },
    {
      key: 'repoId',
      label: 'Repository ID',
      hint: 'The data-repo-id in your Giscus code.',
      placeholder: 'R_…',
      required: true,
      max: 100,
      problem: (v) => (REPO_ID.test(v) ? null : 'Enter the data-repo-id from your Giscus code. It starts with R_.')
    },
    {
      key: 'category',
      label: 'Discussion category',
      hint: 'Only discussions in this category are looked through for an entry’s thread. Leave it empty to look through them all.',
      placeholder: 'Announcements',
      max: 100
    },
    {
      key: 'categoryId',
      label: 'Category ID',
      hint: 'The data-category-id in your Giscus code: the category new threads are started in.',
      placeholder: 'DIC_…',
      required: true,
      max: 100,
      problem: (v) => (CATEGORY_ID.test(v) ? null : 'Enter the data-category-id from your Giscus code. It starts with DIC_.')
    },
    {
      key: 'mapping',
      label: 'Find each entry’s thread by',
      options: [
        { value: 'specific', label: 'Its permanent ID' },
        {
          value: 'pathname',
          label: 'Its page’s path',
          warning: 'Changing an entry’s slug changes its path, so its page starts a new thread and leaves the old comments behind.'
        },
        {
          value: 'url',
          label: 'Its page’s full address',
          warning:
            'Changing an entry’s slug, or your site’s domain, changes its address, so its page starts a new thread and leaves the old comments behind.'
        },
        {
          value: 'title',
          label: 'Its page’s title',
          warning: 'Changing an entry’s title starts a new thread on its page and leaves the old comments behind.'
        },
        {
          value: 'og:title',
          label: 'Its social sharing title',
          warning: 'Changing an entry’s social sharing title starts a new thread on its page and leaves the old comments behind.'
        }
      ]
    },
    {
      key: 'strict',
      label: 'Match threads',
      hint: 'GitHub can find a thread with a similar title. An exact match finds only threads Giscus started. Threads found by permanent ID always match exactly.',
      options: [
        { value: '0', label: 'By similar title' },
        { value: '1', label: 'Exactly' }
      ]
    },
    {
      key: 'reactionsEnabled',
      label: 'Reactions to the entry',
      options: [
        { value: '1', label: 'Shown above the comments' },
        { value: '0', label: 'Hidden' }
      ]
    },
    {
      key: 'inputPosition',
      label: 'Comment box',
      options: [
        { value: 'bottom', label: 'Below the comments' },
        { value: 'top', label: 'Above the comments' }
      ]
    },
    {
      key: 'theme',
      label: 'Theme',
      options: [
        { value: FOLLOWS, label: 'Match the page' },
        { value: 'light', label: 'GitHub Light' },
        { value: 'light_high_contrast', label: 'GitHub Light High Contrast' },
        { value: 'light_protanopia', label: 'GitHub Light Protanopia & Deuteranopia' },
        { value: 'light_tritanopia', label: 'GitHub Light Tritanopia' },
        { value: 'dark', label: 'GitHub Dark' },
        { value: 'dark_high_contrast', label: 'GitHub Dark High Contrast' },
        { value: 'dark_protanopia', label: 'GitHub Dark Protanopia & Deuteranopia' },
        { value: 'dark_tritanopia', label: 'GitHub Dark Tritanopia' },
        { value: 'dark_dimmed', label: 'GitHub Dark Dimmed' },
        { value: 'transparent_dark', label: 'Transparent Dark' },
        { value: 'noborder_light', label: 'NoBorder Light' },
        { value: 'noborder_dark', label: 'NoBorder Dark' },
        { value: 'noborder_gray', label: 'NoBorder Gray' },
        { value: 'cobalt', label: 'RNM Cobalt' },
        { value: 'purple_dark', label: 'Purple Dark' },
        { value: 'gruvbox', label: 'Gruvbox' },
        { value: 'gruvbox_dark', label: 'Gruvbox Dark' },
        { value: 'gruvbox_light', label: 'Gruvbox Light' },
        { value: 'catppuccin_latte', label: 'Catppuccin Latte' },
        { value: 'catppuccin_frappe', label: 'Catppuccin Frappé' },
        { value: 'catppuccin_macchiato', label: 'Catppuccin Macchiato' },
        { value: 'catppuccin_mocha', label: 'Catppuccin Mocha' },
        { value: 'fro', label: 'Fro' }
      ]
    }
  ],
  origins: [ORIGIN],
  client: CLIENT
};
