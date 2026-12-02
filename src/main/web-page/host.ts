/**
 * Which web pages one run of the assistant may read (#3270), and the pages it has read.
 *
 * A model that has read a hostile page could be talked into sending what it knows of the project somewhere in an
 * address, so it never makes one up: a run reads only the addresses the author wrote in their own messages (with the
 * root page of each site), and links the pages it read gave to the same site, each exactly as given. That is decided
 * before anything is asked, a name looked up included.
 */
import type { WebPage, WebPageHost, WebPageRead } from '@agent/web-page-tool';
import { tldts } from '../lazy-packages';
import { extractWebPage } from './extract';
import { fetchPage, WebPageError, type FetchPageOptions } from './fetch';

/** The most pages one run asks for, and the most addresses it may be allowed. */
const MAX_FETCHES = 40;
const MAX_ALLOWED = 5000;

/** A host without its leading "www.", which a site answers with or without. */
const site = (u: URL): string => u.hostname.replace(/\.$/, '').replace(/^www\./, '');
/** An address without its fragment, which is never sent. */
const exact = (u: URL): string => u.href.replace(/#.*$/s, '');
/** What an address is also known by: whatever its scheme, "www." and closing slash. */
const keyOf = (u: URL): string => `${site(u)}${u.port && `:${u.port}`}${u.pathname.replace(/\/+$/, '') || '/'}${u.search}`;
/** Whether `to` is on the same site as `from`, and never back from https to http. */
const sameSite = (from: URL, to: URL): boolean => site(from) === site(to) && !(from.protocol === 'https:' && to.protocol === 'http:');

const ADDRESS_END = '\\s"\'<>`\\\\|。，、；：！？）】」』”’';
const SCHEMED = new RegExp(`\\bhttps?://[^${ADDRESS_END}]+`, 'gi');
const BARE = new RegExp(`(?<![\\w@./:-])((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.){1,6}[a-z]{2,24})(?![\\w@-])([/?][^${ADDRESS_END}]*)?`, 'gi');
/** Endings that are also a kind of file: "notes.md" is no site, "www.notes.md" or "notes.md/about" is. */
const FILE_ENDINGS = /\.(?:md|zip|mov|py|sh|rs|pl|ps|cc|so)$/i;

/** An address as prose ends it: without the punctuation after it, or a closing bracket it did not open. */
function trimmed(token: string): string {
  let t = token;
  for (;;) {
    const last = t.at(-1);
    if (last && '.,;:!?*_~]}'.includes(last)) t = t.slice(0, -1);
    else if (last === ')' && t.split('(').length < t.split(')').length) t = t.slice(0, -1);
    else return t;
  }
}

/** The web addresses a text names, those it names without a scheme ("acme.com/about") over https. */
export function addressesIn(text: string): URL[] {
  const out: URL[] = [];
  const add = (address: string) => {
    if (address.length <= 2048 && URL.canParse(address)) out.push(new URL(address));
  };
  const rest = text.replace(SCHEMED, (token) => {
    // "[acme](https://acme.com)" and "https://acme.com](…" end at the bracket.
    add(trimmed(token.split('](')[0]));
    return ' ';
  });
  for (const m of rest.matchAll(BARE)) {
    const [whole, host] = m;
    if (FILE_ENDINGS.test(host) && !/^www\./i.test(host) && !trimmed(m[2] ?? '')) continue;
    // "Done.It is": a sentence's start, not an ending of a name.
    if (/\.[A-Z][a-z]+$/.test(host)) continue;
    const known = tldts().parse(host);
    if (known.isIcann && known.domain) add(`https://${trimmed(whole)}`);
  }
  return out;
}

export function createWebPageHost(signal: AbortSignal, opts: Omit<FetchPageOptions, 'signal' | 'redirect'> = {}): WebPageHost {
  /** What may be asked, exactly as given, and which of them an address written a little differently means. */
  const allowed = new Set<string>();
  const alias = new Map<string, string>();
  /** The pages read, by the address asked, and by the one they were at: a page is one reading to the end of the request. */
  const pages = new Map<string, WebPage>();
  const finals = new Map<string, WebPage>();
  let fetches = 0;
  const allow = (url: URL, first = false) => {
    const href = exact(url);
    if (href.length > 2048 || (allowed.size >= MAX_ALLOWED && !allowed.has(href))) return;
    allowed.add(href);
    if (first || !alias.has(keyOf(url))) alias.set(keyOf(url), href);
  };
  return {
    name(text, earlier = false) {
      for (const url of addressesIn(text)) {
        // What the author says now is what an address means, over what they or a page said before.
        if (!earlier || !url.search) allow(url, !earlier);
        // An address that signs in is refused as it is asked, and never opens its site's root with it.
        if (!url.username && !url.password) allow(new URL('/', url));
      }
    },
    named: () => allowed.size > 0,
    async read(address): Promise<WebPageRead> {
      if (!URL.canParse(address)) return { ok: false, kind: 'failed', message: 'That is not a web address. Send the whole address, starting with https:// or http://.' };
      const asked = new URL(address);
      if (asked.protocol !== 'http:' && asked.protocol !== 'https:') return { ok: false, kind: 'refused', message: 'Only http:// and https:// addresses can be read.' };
      const href = allowed.has(exact(asked)) ? exact(asked) : alias.get(keyOf(asked));
      if (!href)
        return {
          ok: false,
          kind: 'refused',
          message: 'Only an address the author wrote in their own messages can be read, or a same-site link of a page read in this request, exactly as given. Read the page that links to it first, or ask the author for the address.'
        };
      const had = finals.get(href) ?? pages.get(href);
      if (had) return { ok: true, page: had };
      if (fetches >= MAX_FETCHES) return { ok: false, kind: 'failed', message: `This request has read the ${MAX_FETCHES} pages it may. Finish with what you have, and tell the author which pages are left.` };
      fetches++;
      try {
        const fetched = await fetchPage(href, {
          ...opts,
          signal,
          redirect: (from, to) => (sameSite(from, to) ? null : `The page redirects to another site or an unencrypted address, which was not read: ${to.origin.slice(0, 200)}. Ask the author for the address if that is the site they mean.`)
        });
        const at = new URL(fetched.url);
        const content = fetched.type === 'html' ? extractWebPage(fetched.body, fetched.url) : extractText(fetched.body);
        // Copied, so a page kept never holds on to the whole reply its words were cut from.
        const page = JSON.parse(JSON.stringify({ url: fetched.url, status: fetched.status, ...content })) as WebPage;
        allow(at);
        const kept = finals.get(exact(at));
        pages.set(href, kept ?? page);
        if (kept) return { ok: true, page: kept };
        finals.set(exact(at), page);
        for (const l of [...page.navigation, ...page.links]) {
          const to = new URL(l.href);
          if (/^https?:$/.test(to.protocol) && sameSite(at, to)) allow(to);
        }
        return { ok: true, page };
      } catch (e) {
        if (e instanceof WebPageError) return { ok: false, kind: e.kind, message: e.message };
        throw e;
      }
    }
  };
}

const MAX_TEXT = 200_000;
/** A plain text file as a page with nothing but its words. */
function extractText(body: string): Omit<WebPage, 'url' | 'status'> {
  // eslint-disable-next-line no-control-regex
  const text = body.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '');
  return { ...extractWebPage('', 'https://x.invalid/'), text: text.slice(0, MAX_TEXT).replace(/[\uD800-\uDBFF]$/, ''), cutShort: text.length > MAX_TEXT, plain: true };
}
