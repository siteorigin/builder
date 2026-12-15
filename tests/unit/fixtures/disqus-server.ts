/**
 * A stand-in for a Disqus forum's `embed.js` (#5801), for tests of its client: as it runs it reads
 * `window.disqus_config`, defines `DISQUS.reset`, and draws into `#disqus_thread` a moment later, as Disqus goes on
 * working after its script has run. A reset takes the last thread away, and with `reload` draws again into the element it
 * first found. `window.disqusLog` records what it drew and where.
 */
export const DISQUS_EMBED = `(function () {
	const log = (window.disqusLog ||= { runs: 0, resets: 0, drawn: [], lost: 0 });
	log.runs++;
	let kept = null;
	let config = window.disqus_config;
	const draw = () =>
		setTimeout(() => {
			const thread = (kept ||= document.getElementById('disqus_thread'));
			const said = { page: {} };
			config.call(said);
			if (!thread || !thread.isConnected) return void log.lost++;
			const p = document.createElement('p');
			p.textContent = 'Comments of ' + said.page.identifier;
			p.dataset.colour = getComputedStyle(thread).color;
			thread.replaceChildren(p);
			log.drawn.push({ ...said.page, language: said.language, hidden: !thread.offsetParent });
		}, 20);
	window.DISQUS = {
		reset(options) {
			log.resets++;
			kept?.replaceChildren();
			if (!options.reload) return;
			config = options.config;
			draw();
		}
	};
	draw();
})();`;
