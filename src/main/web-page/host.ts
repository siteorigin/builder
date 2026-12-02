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
/** An address as a run knows it: whatever its scheme, "www.", fragment and closing slash. */
const keyOf = (u: URL): string => `${site(u)}${u.port && `:${u.port}`}${u.pathname.replace(/\/+$/, '') || '/'}${u.search}`;
/** Whether `to` is on the same site as `from`, and never back from https to http. */
const sameSite = (from: URL, to: URL): boolean => site(from) === site(to) && !(from.protocol === 'https:' && to.protocol === 'http:');

const ADDRESS_END = '\\s"\'<>`\\\\|。，、；：！？）】」』”’';
const SCHEMED = new RegExp(`\\bhttps?://[^${ADDRESS_END}]+`, 'gi');
const BARE = new RegExp(`(?<![\\w@./:-])((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.){1,6}[a-z]{2,24})(?![\\w@-])(/[^${ADDRESS_END}]*)?`, 'gi');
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

/** The web addresses a text names, with `bare` those it names by their site alone ("acme.com/about"), read over https. */
export function addressesIn(text: string): Array<{ url: URL; bare: boolean }> {
  const out: Array<{ url: URL; bare: boolean }> = [];
  const add = (address: string, bare: boolean) => {
    if (address.length <= 2048 && URL.canParse(address)) out.push({ url: new URL(address), bare });
  };
  const rest = text.replace(SCHEMED, (token) => {
    // "[acme](https://acme.com)" and "https://acme.com](…" end at the bracket.
    add(trimmed(token.split('](')[0]), false);
    return ' ';
  });
  for (const m of rest.matchAll(BARE)) {
    const [whole, host] = m;
    if (FILE_ENDINGS.test(host) && !/^www\./i.test(host) && !m[2]) continue;
    // "Done.It is": a sentence's start, not an ending of a name.
    if (/\.[A-Z][a-z]+$/.test(host)) continue;
    const known = tldts().parse(host);
    if (known.isIcann && known.domain) add(`https://${trimmed(whole)}`, true);
  }
  return out;
}

export function createWebPageHost(signal: AbortSignal, opts: Omit<FetchPageOptions, 'signal' | 'redirect'> = {}): WebPageHost {
  /** What may be asked, by keyOf: exactly the address given, with `bare` the scheme left to the model. */
  const allowed = new Map<string, { url: string; bare: boolean }>();
  const pages = new Map<string, WebPage>();
  let fetches = 0;
  const allow = (url: URL, bare = false) => {
    const key = keyOf(url);
    const had = allowed.get(key);
    if (had ? !had.bare && !(had.url.startsWith('http:') && url.protocol === 'https:') : allowed.size >= MAX_ALLOWED) return;
    const clean = new URL(url);
    clean.hash = '';
    allowed.set(key, { url: clean.href, bare });
  };
  return {
    name(text, earlier = false) {
      for (const { url, bare } of addressesIn(text)) {
        if (!earlier || !url.search) allow(url, bare);
        // An address that signs in is refused as it is asked, and never opens its site's root with it.
        if (!url.username && !url.password && !allowed.has(keyOf(new URL('/', url)))) allow(new URL('/', url), bare);
      }
    },
    named: () => allowed.size > 0,
    async read(address): Promise<WebPageRead> {
      if (!URL.canParse(address)) return { ok: false, kind: 'failed', message: 'That is not a web address. Send the whole address, starting with https:// or http://.' };
      const asked = new URL(address);
      const key = keyOf(asked);
      const had = pages.get(key);
      if (had) return { ok: true, page: had };
      const grant = asked.protocol === 'http:' || asked.protocol === 'https:' ? allowed.get(key) : undefined;
      if (asked.protocol !== 'http:' && asked.protocol !== 'https:') return { ok: false, kind: 'refused', message: 'Only http:// and https:// addresses can be read.' };
      if (!grant)
        return {
          ok: false,
          kind: 'refused',
          message: 'Only an address the author wrote in their own messages can be read, or a same-site link of a page read in this request, exactly as given. Read the page that links to it first, or ask the author for the address.'
        };
      if (fetches >= MAX_FETCHES) return { ok: false, kind: 'failed', message: `This request has read the ${MAX_FETCHES} pages it may. Finish with what you have, and tell the author which pages are left.` };
      fetches++;
      try {
        const fetched = await fetchPage(grant.bare && asked.protocol === 'http:' ? grant.url.replace(/^https:/, 'http:') : grant.url, {
          ...opts,
          signal,
          redirect: (from, to) => (sameSite(from, to) ? null : `The page redirects to another site or an unencrypted address, which was not read: ${to.origin.slice(0, 200)}. Ask the author for the address if that is the site they mean.`)
        });
        const at = new URL(fetched.url);
        const content = fetched.type === 'html' ? extractWebPage(fetched.body, fetched.url) : extractText(fetched.body);
        const page: WebPage = { url: fetched.url, status: fetched.status, ...content };
        pages.set(key, page);
        pages.set(keyOf(at), page);
        allow(at);
        for (const l of [...content.navigation, ...content.links]) {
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
