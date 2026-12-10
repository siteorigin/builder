/**
 * The ButtonAction helper (#5392): a button that copies text to the visitor's clipboard, or calls one of the site's own
 * API endpoints with a GET, in place of going somewhere (LinkNode.clickAction, shared/button-actions.ts). Plain Svelte
 * with no Builder runtime in it, imported only by the pages and components that show such a button, so every other
 * page stays as it was (and may still be served as plain HTML, generator/static-pages.ts).
 *
 * The editor's preview variant (`instrument`) runs an action only where a visitor would: in the canvas's Preview, which
 * the preview bridge marks on the page's root (LIVE_ACTIONS_ATTR), in a page opened on its own in a browser (Open in
 * browser), or in a live session guest's viewer. In Edit the bridge takes every click to select, and a page the editor only shows (Insert, a component's
 * preview, a measurement or a picture of it) does nothing and says so, so no call reaches the author's endpoint from
 * there.
 */

/** Where the helper is written, beside Link.svelte. */
export const BUTTON_ACTION_FILE = 'ButtonAction.svelte';

/** The attribute the preview bridge puts on the page's root while the canvas shows it in Preview. */
export const LIVE_ACTIONS_ATTR = 'data-so-live-actions';

/** How long a status shows before it goes, in milliseconds. */
const STATUS_SHOWN = 4000;

export function buttonActionSvelte(instrument = false): string {
  // Only the editor's preview asks where it is; the website runs every action a visitor starts.
  const gate = instrument
    ? `
		// The editor's preview runs an action only in the canvas's Preview, in a page opened on its own in a browser, or
		// for a guest of a live session, who uses the site as a visitor would.
		const alone = (window.parent === window && !/Electron\\//.test(navigator.userAgent)) || !!window.__siteoriginLiveViewer;
		if (!alone && !document.documentElement.hasAttribute(${JSON.stringify(LIVE_ACTIONS_ATTR)})) {
			say(null, 'This button works in Preview.');
			return;
		}`
    : '';
  // The editor's own frame is never given the clipboard, so the preview says where copying can be tried.
  const copyFailed = instrument
    ? `window.parent === window || window.__siteoriginLiveViewer ? say('actionCopyFailed') : say(null, 'The editor’s preview can’t copy. Open the page in a browser to try it.')`
    : `say('actionCopyFailed')`;
  return `<script module>
	// The one status showing on the page: a newer one from another button takes its place rather than covering it.
	let showing;
</script>

<script>
	/**
	 * A button that copies text to the visitor's clipboard (\`action\`: { kind: 'copy', text }) or calls one of the
	 * site's own API endpoints with a GET (\`action\`: { kind: 'api', route }), in place of going somewhere. What
	 * happened (copied, couldn't copy, working, done, failed) shows in a status message for a few seconds, which screen
	 * readers announce; the button's own name stays as it is. A call ignores further clicks until it is answered, and
	 * one still waiting when the button leaves the page is let go.
	 */
	import { onDestroy } from 'svelte';
	import { resolve } from '$app/paths';
	import SoLink from './Link.svelte';
	import { visitorText, visitorTextLang } from './visitor-text.js';

	let { action = null, appearance = '', children, ...rest } = $props();
	// The words in the page's language, read as each status is said, and the language to mark them with (the editor's
	// own words, said without a key, are English).
	const text = visitorText();
	const textLang = visitorTextLang();
	let status = $state('');
	let said = $state(null);
	let busy = $state(false);
	let timer;
	let request;
	// Each click's turn: an answer to an earlier one, or one that comes after the button has gone, changes nothing.
	let turn = 0;

	const hush = () => {
		clearTimeout(timer);
		status = '';
		said = null;
	};

	/** Shows the visitor wording \`key\` (or \`words\`, the editor's own), for a few seconds unless \`stays\`. */
	const say = (key, words = text()[key], stays = false) => {
		if (showing && showing !== hush) showing();
		showing = hush;
		clearTimeout(timer);
		status = words;
		said = key;
		if (!stays) timer = setTimeout(hush, ${STATUS_SHOWN});
	};

	function run() {
		if (busy) return;
		const mine = ++turn;
		// Said again from empty, so the same words are announced again.
		hush();${gate}
		if (action?.kind === 'copy') {
			// Asked for at once, while the click still lets the page write to the clipboard.
			let writing;
			try {
				writing = navigator.clipboard.writeText(String(action.text ?? ''));
			} catch (error) {
				writing = Promise.reject(error);
			}
			writing.then(
				() => mine === turn && say('actionCopied'),
				() => mine === turn && (${copyFailed})
			);
		} else if (action?.kind === 'api' && typeof action.route === 'string') {
			busy = true;
			say('actionWorking', undefined, true);
			request = new AbortController();
			// The site's own address only, and that address itself: a redirect (to a sign-in page, say) is a failure,
			// never an answer.
			fetch(resolve(action.route), {
				method: 'GET',
				mode: 'same-origin',
				credentials: 'same-origin',
				redirect: 'error',
				signal: request.signal
			})
				.then(
					(response) => mine === turn && say(response.ok ? 'actionDone' : 'actionFailed'),
					() => mine === turn && say('actionFailed')
				)
				.finally(() => {
					if (mine !== turn) return;
					busy = false;
					request = undefined;
				});
		}
	}

	onDestroy(() => {
		turn++;
		clearTimeout(timer);
		if (showing === hush) showing = undefined;
		request?.abort();
	});
</script>

<SoLink link={null} {appearance} so_control aria-busy={busy || undefined} onclick={run} {...rest}>{@render children?.()}</SoLink><span class="so-action-status" role="status" lang={said ? textLang(said) : status ? 'en' : undefined}>{status}</span>

<style>
	/* Out of the page's flow, so it takes no room beside the button, and shown at the foot of the window while it speaks. */
	.so-action-status {
		position: fixed;
		inset-inline: 0;
		bottom: 1.5rem;
		z-index: 2147483000;
		width: max-content;
		max-width: calc(100vw - 2rem);
		margin-inline: auto;
		pointer-events: none;
	}
	.so-action-status:not(:empty) {
		padding: 0.5rem 0.875rem;
		border-radius: 0.5rem;
		background: CanvasText;
		color: Canvas;
		font-size: 0.875rem;
		line-height: 1.4;
		box-shadow: 0 4px 16px rgb(0 0 0 / 0.2);
	}
</style>
`;
}

/** The helper as visitors get it. */
export const BUTTON_ACTION_SVELTE = buttonActionSvelte();
