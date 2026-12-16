import type { SiteDoc } from '@shared/types';
import { asksConsent, CONSENT_PURPOSE_ATTRS, integrationPurpose, usableIntegrations } from '@shared/integrations';
import { LINK_EVENT_ATTR, LINK_EVENT_MAX } from '@shared/link-count';

/**
 * Counting clicks on the links an author chose (#3614, shared/link-count.ts) on the published website. A counted link's
 * anchor carries LINK_EVENT_ATTR (the event's name, or empty for the link's own words); one small classic script in
 * every page's <head> listens on the document for a click on one (the primary button, a modifier key held or not, or
 * Enter) or a middle-button click, and records one event in each added service that records events, through the
 * service's own call (Integration.event). It never stops or delays the click: the browser follows the link, opens its
 * tab or downloads its file as ever, whether a service's script has loaded, is slow, or never will. Being plain HTML in
 * the head, it runs on a page served without SvelteKit's scripts (csr = false) as on any other, and one listener on
 * the document serves every page a visitor moves to without a reload.
 *
 * On a site that asks visitors for consent, it is in the head from the start, but records an event in a service only
 * while the visitor's answer on <html> for that service's purpose (CONSENT_PURPOSE_ATTRS, which the consent script keeps)
 * is yes: nothing before they accept (nor queued, for a service to send once it loads), and nothing once they withdraw.
 * The services' own scripts wait for consent as ever (./privacy-consent). The editor's preview has neither the script nor the services.
 *
 * `recordEvent(name, url)` is the one way the script records an event, so a later action (a form sent) can use it too.
 */

/** The script's helpers an Integration.event may call, by name. */
const HELPERS: Readonly<Record<string, string>> = {
  // A goal name DataFast takes (https://datafa.st/docs/custom-goals): lowercase letters, digits, _, - and :, at most 64.
  // Accents are dropped ("Réserver" is reserver); one with none of those characters is link_click. "payment" and
  // "identify" are calls of its own, so a link named so is told apart.
  datafastGoalName: `const datafastGoalName = (name) => {
		const n = name.toLowerCase().normalize('NFD').replace(/\\p{M}/gu, '').replace(/[^a-z0-9_:-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 64).replace(/_+$/, '');
		if (!n) return 'link_click';
		return n === 'payment' || n === 'identify' ? 'link_' + n : n;
	};`,
  // A name Betterloop's Custom events by name view counts (https://betterloopai.com/docs/analytics): a letter, then
  // letters, digits, _, -, . and :, at most 80. Its script sends a run of 24 or more letters, digits, _ and - as [id],
  // and so a standalone number of 7 or more digits: an identifier (a file's generated name) becomes id and a number
  // number, as the script would hide them, and the words are joined by periods ("Book a call" is Book.a.call) so they
  // never form such a run; a colon becomes one too, as the script hides what follows a word like Token:. Accents are dropped; one that starts otherwise, or would be taken for a sent form's
  // form_submitted, is prefixed, which also keeps it out of the names starting with $ that Betterloop reserves for its
  // own, and one with none of those characters is link_click.
  betterloopEventName: `const betterloopEventName = (name) => {
		let n = name.normalize('NFD').replace(/\\p{M}/gu, '').replace(/\\b[A-Za-z0-9_-]{24,}\\b/g, 'id').replace(/\\b\\d{7,}\\b/g, 'number');
		n = n.replace(/[^A-Za-z0-9_.-]+/g, '.').replace(/\\.{2,}/g, '.').replace(/^\\.+|\\.+$/g, '');
		if (!n) return 'link_click';
		if (!/^[A-Za-z]/.test(n) || n === 'form_submitted') n = 'link.' + n;
		n = n.replace(/[A-Za-z0-9_-]{24,}/g, (run) => run.slice(0, 23)).slice(0, 80).replace(/\\.+$/, '');
		return n.replace(/\\b\\d{7,}\\b/g, 'number');
	};`,
  // A name Google Analytics takes (https://support.google.com/analytics/answer/13316687): letters, digits and
  // underscores, starting with a letter, at most 40 characters, and none of its own names or prefixes. The author's
  // words stay readable ("Book a call" is Book_a_call); one that is none of those characters is link_click.
  googleEventName: `const googleEventName = (name) => {
		let n = name.replace(/[^\\p{L}\\p{M}\\p{N}_]+/gu, '_').replace(/^_+|_+$/g, '');
		if (!n) return 'link_click';
		if (!/^\\p{L}/u.test(n) || /^(?:firebase_|ga_|google_|gtag_|query_id)/i.test(n) || GOOGLE_NAMES.has(n.toLowerCase())) n = 'link_' + n;
		return Array.from(n).slice(0, 40).join('').replace(/_+$/, '');
	};
	const GOOGLE_NAMES = new Set(['app_remove', 'app_store_refund', 'app_store_subscription_cancel', 'app_store_subscription_renew', 'click', 'error', 'file_download', 'first_open', 'first_visit', 'form_start', 'form_submit', 'in_app_purchase', 'page_view', 'scroll', 'session_start', 'user_engagement', 'video_complete', 'video_progress', 'video_start', 'view_complete', 'view_search_results']);`
};

/** A string literal that is safe inside an inline <script>, whatever it holds. */
const scriptString = (s: string) =>
  JSON.stringify(s).replace(/[<\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

/**
 * Each added service's call that records an event, in the order Site settings lists them, with the attribute on <html>
 * that says the visitor's answer for its purpose on a site that asks (CONSENT_PURPOSE_ATTRS).
 */
export function eventCalls(site: Pick<SiteDoc, 'integrations'>): Array<{ call: string; says: string }> {
  return usableIntegrations(site).flatMap(({ integration: i, settings }) =>
    i.event ? [{ call: i.event(settings), says: CONSENT_PURPOSE_ATTRS[integrationPurpose(i)] }] : []
  );
}

/** Whether the published website records events: a service it has added records them. */
export const recordsEvents = (site: Pick<SiteDoc, 'integrations'>): boolean => eventCalls(site).length > 0;

/**
 * The script that counts clicks on the site's counted links (see the file's comment), for every page's <head>: empty
 * when no added service records events (none at all, or Cloudflare Web Analytics alone).
 */
export function linkEventsScript(site: Pick<SiteDoc, 'integrations' | 'privacyConsent'>): string {
  const calls = eventCalls(site);
  if (!calls.length) return '';
  const helpers = Object.entries(HELPERS)
    .filter(([name]) => calls.some((c) => c.call.includes(`${name}(`)))
    .map(([, source]) => `\n\t${source}`)
    .join('');
  const asks = asksConsent(site);
  const consent = asks
    ? `\n\t\t\t// Only while the visitor accepts its purpose: the consent script keeps their answers on <html>.\n\t\t\tif (d.documentElement.getAttribute(says) !== 'accept') continue;`
    : '';
  return `<script>(() => {
	const d = document, mark = Symbol.for('so-link-events');
	if (d[mark]) return;
	d[mark] = true;
	const ATTR = ${scriptString(LINK_EVENT_ATTR)}, MAX = ${LINK_EVENT_MAX};${helpers}
	// Each added service's own call${asks ? ', and the answer it goes by' : ''}. One that fails, or has not loaded, never stops the others or the click.
	const SEND = [${calls.map((c) => `\n\t\t[${c.call}${asks ? `, ${scriptString(c.says)}` : ''}]`).join(',')}
	];
	const recordEvent = (name, url) => {
		for (const [send${asks ? ', says' : ''}] of SEND) {${consent}
			try {
				const sent = send(name, url);
				if (sent && typeof sent.catch === 'function') sent.catch(() => {});
			} catch {}
		}
	};
	// A name as one line, at most MAX characters, never ending in half a character.
	const line = (text) => {
		const t = String(text || '').replace(/\\s+/g, ' ').trim();
		return t.length > MAX ? t.slice(0, MAX).replace(/[\\ud800-\\udbff]$/, '').trim() : t;
	};
	// The same link drawn again beside this one, past the page's markers and the spaces between: in text, one link
	// whose words are partly bold, italic or code is an anchor for each part, set differently from the part beside it. A
	// link anywhere else (another tab, another name, another file), or set as this one is (a button beside a button),
	// is another link.
	const same = (a) => JSON.stringify(['href', 'target', 'rel', 'download', ATTR].map((k) => a.getAttribute(k)));
	const marks = (a) => {
		const kinds = new Set();
		const w = d.createTreeWalker(a, 4);
		for (let t = w.nextNode(); t; t = w.nextNode()) {
			if (!t.nodeValue.trim()) continue;
			const b = t.parentElement.closest('strong, b'), i = t.parentElement.closest('em, i'), c = t.parentElement.closest('code');
			kinds.add((b && a.contains(b) ? 'S' : '') + (i && a.contains(i) ? 'E' : '') + (c && a.contains(c) ? 'C' : ''));
		}
		return [...kinds].sort().join();
	};
	const beside = (a, back) => {
		let n = back ? a.previousSibling : a.nextSibling, gap = '';
		for (; n && (n.nodeType === 8 || (n.nodeType === 3 && !n.nodeValue.trim())); n = back ? n.previousSibling : n.nextSibling) if (n.nodeType === 3) gap = ' ';
		return n && n.nodeType === 1 && n.localName === 'a' && same(n) === same(a) && marks(n) !== marks(a) ? { n, gap } : null;
	};
	// All of a link's words, from its first part to its last, as a visitor reads them: without a soft hyphen or a word
	// joiner, which only say where a line may or may not break (the header's notice joins its link's last word to its
	// arrow with one).
	const words = (a) => {
		let first = a, text = '';
		for (let m = beside(first, true); m; m = beside(first, true)) first = m.n;
		for (let m = { n: first, gap: '' }; m; m = beside(m.n, false)) text += m.gap + m.n.innerText;
		return text.replace(/[\\u00ad\\u2060]/g, '');
	};
	// A counted link with no name of its own is named by its words as a visitor sees them, else by what names it to
	// assistive technology, else by its picture's description, else by the file it downloads or the site it goes to.
	const named = (a) => {
		const byId = (a.getAttribute('aria-labelledby') || '').split(/\\s+/).map((id) => d.getElementById(id)?.textContent || '').join(' ');
		const picture = [...a.querySelectorAll('img[alt]')].map((img) => img.alt).join(' ');
		let host = '';
		try {
			host = new URL(a.href).hostname;
		} catch {}
		for (const name of [words(a), a.getAttribute('aria-label'), byId, picture, a.getAttribute('download'), host]) if (line(name)) return line(name);
		return 'Link';
	};
	// Heard before anything on the page can stop it (the router following a link of this site's own address, a menu
	// closing as its link is chosen), and whatever they then do with it: the visitor chose the link.
	const clicked = (e) => {
		// A right or other button opens no link.
		if (e.type === 'click' ? e.button !== 0 : e.button !== 1) return;
		// The nearest link around what was clicked, never a counted card around a link of its own.
		const a = e.target instanceof Element ? e.target.closest('a[href]') : null;
		if (!a || !a.hasAttribute(ATTR)) return;
		recordEvent(line(a.getAttribute(ATTR)) || named(a), a.href);
	};
	addEventListener('click', clicked, true);
	addEventListener('auxclick', clicked, true);
})();</script>`;
}
