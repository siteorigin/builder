/**
 * A stand-in for giscus.app (#5798), for tests of its client: its `client.js` as far as that depends on it, with what it
 * does to a page it isn't cleaned up from (https://github.com/giscus/giscus/blob/main/client.ts), and the page its frame
 * shows, which draws what it was asked for and answers `setConfig`. The frame signs out, or says its sign-in expired,
 * when a test calls `giscusFrame`.
 */
export const GISCUS_CLIENT = `(function () {
	const KEY = 'giscus-session';
	const script = document.currentScript;
	const origin = new URL(script.src).origin;
	window.giscusRuns = (window.giscusRuns ?? 0) + 1;
	const meta = (property) => document.querySelector("meta[property='og:" + property + "']")?.content ?? '';
	const url = new URL(location.href);
	let session = url.searchParams.get('giscus') || '';
	const saved = localStorage.getItem(KEY);
	url.searchParams.delete('giscus');
	url.hash = '';
	const cleaned = url.toString();
	if (session) {
		localStorage.setItem(KEY, JSON.stringify(session));
		history.replaceState(undefined, document.title, cleaned);
	} else if (saved) session = JSON.parse(saved);
	const a = script.dataset;
	const params = {
		origin: cleaned,
		session,
		theme: a.theme,
		reactionsEnabled: a.reactionsEnabled || '1',
		emitMetadata: a.emitMetadata || '0',
		inputPosition: a.inputPosition || 'bottom',
		repo: a.repo,
		repoId: a.repoId,
		category: a.category || '',
		categoryId: a.categoryId,
		strict: a.strict || '0'
	};
	if (a.mapping === 'specific') params.term = a.term;
	else if (a.mapping === 'url') params.term = cleaned;
	else if (a.mapping === 'title') params.term = document.title;
	else if (a.mapping === 'og:title') params.term = meta('title');
	else params.term = location.pathname.length < 2 ? 'index' : location.pathname.substring(1).replace(/\\.\\w+$/, '');
	const locale = a.lang ? '/' + a.lang : '';
	const src = () => origin + locale + '/widget?' + new URLSearchParams(params);
	const frame = document.createElement('iframe');
	frame.className = 'giscus-frame giscus-frame--loading';
	frame.title = 'Comments';
	frame.src = src();
	if (a.loading === 'lazy') frame.loading = 'lazy';
	const style = document.getElementById('giscus-css') || document.createElement('link');
	style.id = 'giscus-css';
	style.rel = 'stylesheet';
	style.href = origin + '/default.css';
	document.head.prepend(style);
	const container = document.querySelector('.giscus');
	if (container) container.replaceChildren(frame);
	else {
		const made = document.createElement('div');
		made.className = 'giscus';
		made.append(frame);
		script.insertAdjacentElement('afterend', made);
	}
	const signOut = () => {
		delete params.session;
		frame.src = src();
	};
	window.addEventListener('message', (event) => {
		if (event.origin !== origin || !event.data?.giscus) return;
		window.giscusHeard = (window.giscusHeard ?? 0) + 1;
		const { resizeHeight, signOut: out, error } = event.data.giscus;
		if (resizeHeight) frame.style.height = resizeHeight + 'px';
		if (out) {
			localStorage.removeItem(KEY);
			return signOut();
		}
		if (error?.includes('Bad credentials') && localStorage.getItem(KEY) !== null) {
			localStorage.removeItem(KEY);
			signOut();
		}
	});
})();
`;

/** The frame's page: what it was asked for, as text, and the theme it is in. It listens a moment after it has loaded. */
export const GISCUS_WIDGET = `<!doctype html><meta charset="utf-8"><body><p id="thread"></p><script>
const asked = new URLSearchParams(location.search);
const thread = document.getElementById('thread');
thread.textContent = asked.get('term') + (asked.get('session') ? ' signed in' : '');
thread.dataset.theme = asked.get('theme');
const say = (data) => parent.postMessage({ giscus: data }, new URL(asked.get('origin')).origin);
window.giscusFrame = { signOut: () => say({ signOut: true }), expire: () => say({ error: 'Bad credentials' }) };
setTimeout(() => {
	addEventListener('message', ({ data }) => {
		if (data?.giscus?.setConfig?.theme) thread.dataset.theme = data.giscus.setConfig.theme;
	});
	say({ resizeHeight: 240 });
}, 50);
</script></body>`;
