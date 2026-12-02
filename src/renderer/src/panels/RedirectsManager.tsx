import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { ProjectState, RedirectHost, SiteRedirect } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { isDraftEntry, siteEntries } from '@shared/collections';
import { redirectRecords, resolveRedirects, type LiveRedirect } from '@shared/redirects';
import { isDraftPage } from '@generator/index';
import { redirectHost } from '@generator/host-redirects';
import { runsOnNode } from '@shared/deploy-target';
import { TriangleAlert } from 'lucide-react';
import { Field, Segmented } from '../components/ui';
import { api, applyOps } from '../store';
import { HOSTING_TARGET_EVENT } from '../lib/hosting-target-event';
import { HOSTING_PROVIDER_LABELS, isHostingProvider, type HostingProviderId } from '@shared/hosting';

/** What each host choice writes beside the website, as the select's hint says it. */
const HOST_HINTS: Record<RedirectHost, string> = {
  cloudflare: 'Sends old addresses on with a 301 or 302 redirect, written to _redirects as Cloudflare Pages reads it. Other hosts still send visitors on from each old address’s own page.',
  netlify: 'Writes _redirects as Netlify reads it, with each rule forced past the old address’s page.',
  vercel: 'Writes vercel.json beside the website, and _redirects for Cloudflare Pages.',
  apache: 'Writes .htaccess as Apache and LiteSpeed read it (the usual cPanel hosting): a 301 or 302 redirect for each old address, and the not-found page.'
};
/** The select's one-line hint: the file each host choice writes. */
const HOST_LINES: Record<RedirectHost, string> = {
  cloudflare: 'Written to _redirects, as Cloudflare Pages reads it',
  netlify: 'Written to _redirects, as Netlify reads it',
  vercel: 'Written to vercel.json, and _redirects for Cloudflare Pages',
  apache: 'Written to .htaccess, as Apache and LiteSpeed read it'
};
const HOST_LABELS: Record<RedirectHost, string> = { cloudflare: 'Cloudflare Pages or another host', netlify: 'Netlify', vercel: 'Vercel', apache: 'Apache or LiteSpeed (cPanel)' };

type Kind = 'page' | 'post' | 'path';
/** The form adding a redirect (`from` null) or changing where one goes. */
interface Draft {
  from: string | null;
  typed: string;
  kind: Kind;
  pageId: string;
  entryId: string;
  to: string;
  temporary: boolean;
  revision?: number;
  /** The redirect as it was when the form opened: one changed or removed since is never written over. */
  was?: string;
  /** Which opening of the form this is: a save that ends after another form opened leaves that one alone. */
  opened: number;
}

/** What the old address field says about a file's address, which has no page to send visitors on from. */
const FILE_HINT_HOST = 'An old file, such as /brochure.pdf, is matched exactly as typed. Only your host’s redirect rules send it on, so a host that reads none (such as GitHub Pages) can’t.';
const FILE_HINT_NODE = 'An old file, such as /brochure.pdf, is matched exactly as typed.';

/**
 * Where a redirect sends visitors, in words, with whether it ends at a draft the website leaves out: followed to its
 * end (`live`), so an address, or a chain, that reaches a draft says so too.
 */
function destination(state: ProjectState, r: SiteRedirect, live: LiveRedirect | undefined): { text: string; draft: boolean } {
  const draft = !!live && (live.page ? isDraftPage(state, live.page) : live.entry ? isDraftEntry(live.entry.entry) : false);
  if (r.pageId !== undefined) {
    const page = Object.hasOwn(state.pages, r.pageId) ? state.pages[r.pageId] : undefined;
    return page ? { text: `${page.title} (${page.route})`, draft } : { text: 'A page that no longer exists', draft: false };
  }
  if (r.entryId !== undefined) {
    const entry = siteEntries(state).find((e) => e.entry.id === r.entryId);
    return entry ? { text: `${entry.entry.title} (${entry.route})`, draft } : { text: 'An entry that no longer exists', draft: false };
  }
  return { text: r.to ?? '', draft };
}

/**
 * Site settings, under Redirects: the old addresses the site keeps working, recorded when pages and posts move from an
 * address the website was exported with (or a published post's), or added
 * by the author, each with where it sends visitors and what Project health finds wrong with it, and the host the
 * website's redirect rules are written for. Each change is one step of the history, so Undo takes it back.
 */
/**
 * The host the project publishes to straight from the app (#2492), or null when it has none or it can't be read: a
 * publish there writes that host's own rules, whatever Published on says (#2642).
 */
function useBoundHost(): HostingProviderId | null {
  const [bound, setBound] = useState<HostingProviderId | null>(null);
  useEffect(() => {
    let live = true;
    // Only the latest read lands: one still on its way when the target changes would bring the target as it was.
    let reads = 0;
    const read = () => {
      const n = ++reads;
      Promise.resolve()
        .then(() => api.project.hostingBinding())
        .then((r) => {
          const provider = r?.ok === true ? r.binding?.provider : undefined;
          if (live && n === reads) setBound(isHostingProvider(provider) ? provider : null);
        })
        // A read that fails names no host: never the one an earlier read found.
        .catch(() => void (live && n === reads && setBound(null)));
    };
    read();
    window.addEventListener(HOSTING_TARGET_EVENT, read);
    return () => {
      live = false;
      window.removeEventListener(HOSTING_TARGET_EVENT, read);
    };
  }, []);
  return bound;
}

/** What Published on says while the project publishes to `host` straight from the app. */
export const boundHostHint = (host: HostingProviderId) => `Publishing to ${HOSTING_PROVIDER_LABELS[host]} from SiteOrigin Builder writes ${HOSTING_PROVIDER_LABELS[host]}’s own rules, whatever this says. This setting decides for Export files and Git publishing.`;

export function RedirectsFields({ state, problems, revision, boundHost }: { state: ProjectState; problems: ReadonlyArray<{ site?: string; message: string; severity: string }>; revision?: number; /** The host the project publishes to, given in place of reading it. */ boundHost?: HostingProviderId | null }) {
  const uid = useId();
  const readHost = useBoundHost();
  const bound = boundHost === undefined ? readHost : boundHost;
  const root = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState<{ field: 'from' | 'to' | 'target'; message: string } | null>(null);
  const kindsRef = useRef<HTMLDivElement>(null);
  // A form opened on an existing redirect starts on where it sends visitors (a new one starts on its old address).
  const editing = draft && draft.from !== null ? draft.from : null;
  useEffect(() => {
    if (editing !== null) kindsRef.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus();
  }, [editing]);
  const list = redirectRecords(state);
  // Worked out once per project state, never per keystroke in the form, as the website has them: one kept at a draft's
  // address still sends visitors on.
  const resolved = useMemo(() => resolveRedirects(state, 'website'), [state]);
  const live = useMemo(() => new Map(resolved.live.map((r) => [r.from, r])), [resolved]);
  // The old addresses waiting for a term's archive to have a published post, with that archive's address (#2784).
  const waiting = useMemo(() => new Map(resolved.problems.flatMap((p) => (p.kind === 'pending' ? [[p.from, p.to] as const] : []))), [resolved]);
  // The drafts by address: one at an old address takes it over once it is published (#1363).
  const draftAt = useMemo(() => new Map(Object.values(state.pages).flatMap((p) => (isDraftPage(state, p) ? [[p.route.toLowerCase(), p] as const] : []))), [state]);
  // What the project is now, for a save that comes back refused after it has moved on.
  const now = useRef({ state, revision });
  now.current = { state, revision };
  // The form open now, and how many times one has been opened.
  const shown = useRef(draft);
  shown.current = draft;
  const openings = useRef(0);
  const pages = state.site.pageOrder.filter((id) => Object.hasOwn(state.pages, id)).map((id) => state.pages[id]);
  const posts = siteEntries(state);
  // The entries by collection: under a heading each once more than one collection has some.
  const groups = useMemo(() => {
    const by = new Map<string, [string, string, typeof posts]>();
    for (const p of posts) {
      const id = p.collection.settings.id;
      const g = by.get(id) ?? by.set(id, [id, p.collection.settings.name || id, []]).get(id)!;
      g[2].push(p);
    }
    return [...by.values()];
  }, [posts]);
  const host = redirectHost(state.site);
  const findings = (from: string) => problems.filter((d) => d.site === `redirect:${from}`);

  /** Focus where the author was once the form goes: the row's Edit button, or Add redirect. */
  const refocus = (from: string | null) =>
    requestAnimationFrame(() => (root.current?.querySelector<HTMLElement>(from === null ? '#site-redirects-add' : `[data-from="${CSS.escape(from)}"] .so-redirect-edit`) ?? root.current?.querySelector<HTMLElement>('#site-redirects-add'))?.focus());
  const close = () => {
    const from = draft?.from ?? null;
    setDraft(null);
    refocus(from);
  };
  const open = (r: SiteRedirect | null) => {
    setError(null);
    const kind: Kind = !r ? 'page' : r.pageId !== undefined ? 'page' : r.entryId !== undefined ? 'post' : 'path';
    setDraft({ from: r?.from ?? null, typed: '', kind, pageId: r?.pageId ?? pages[0]?.id ?? '', entryId: r?.entryId ?? posts[0]?.entry.id ?? '', to: r?.to ?? '', temporary: r?.temporary === true, revision, was: r ? JSON.stringify(r) : undefined, opened: ++openings.current });
  };
  const save = async () => {
    if (!draft) return;
    const typed = draft.typed.trim();
    const to = draft.to.trim();
    if (draft.from === null && !typed) return setError({ field: 'from', message: 'Type the old address, such as /old-services/.' });
    // An empty address is never taken for Home.
    if (draft.kind === 'path' && !to) return setError({ field: 'to', message: 'Type the address it sends visitors to, such as /blog/, / for Home, or https://shop.example.com/.' });
    // A page or post that has gone is never saved again as the destination: the form asks for its replacement.
    if (draft.kind === 'page' && !pages.some((p) => p.id === draft.pageId)) return setError({ field: 'target', message: 'Choose the page it sends visitors to now.' });
    if (draft.kind === 'post' && !posts.some((p) => p.entry.id === draft.entryId)) return setError({ field: 'target', message: 'Choose the entry it sends visitors to now.' });
    // A query or section alone is not taken for Home's: it is refused, asking for the address it follows.
    const target = draft.kind === 'page' ? { pageId: draft.pageId } : draft.kind === 'post' ? { entryId: draft.entryId } : { to: /^[/?#]/.test(to) || /^[a-z][a-z0-9+.-]*:/i.test(to) ? to : `/${to}` };
    const op: EditOperation =
      draft.from === null
        ? { type: 'redirect.add', from: typed.startsWith('/') ? typed : `/${typed}`, ...target, ...(draft.temporary ? { temporary: true } : {}) }
        : { type: 'redirect.update', from: draft.from, ...target, temporary: draft.temporary };
    // Against the project as it was when the form opened: a redirect removed and made again meanwhile is not changed.
    const done = await applyOps([op], draft.from === null ? 'Add redirect' : 'Change redirect', undefined, draft.revision);
    // The list shows the change before the save is answered (on a slow disk, long before), so the author may already
    // have opened another redirect's form: that one stays open.
    if (shown.current?.opened !== draft.opened) return;
    if (done) close();
    // Refused, the form stays as typed, and saving again checks it against the project as it is now, which the list
    // shows; unless the redirect it changes was itself changed or removed meanwhile: then the form closes on it.
    else if (draft.from !== null && JSON.stringify(redirectRecords(now.current.state).find((r) => r.from === draft.from)) !== draft.was) close();
    else setDraft((d) => d && { ...d, revision: now.current.revision });
  };
  const remove = async (from: string) => {
    if (await applyOps([{ type: 'redirect.remove', from }], 'Remove redirect', undefined, revision)) refocus(null);
  };

  const form = draft && (
    <form
      className="so-redirect-form"
      aria-label={draft.from === null ? 'New redirect' : `Where ${draft.from} sends visitors`}
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      {draft.from === null && (
        <Field label="Old address" info={runsOnNode(state.site) ? FILE_HINT_NODE : FILE_HINT_HOST} error={error?.field === 'from' ? error.message : undefined}>
          <input id={`${uid}-from`} className="input" value={draft.typed} placeholder="/old-services/ or /about.html" autoFocus onChange={(e) => (setError(null), setDraft({ ...draft, typed: e.target.value }))} />
        </Field>
      )}
      <div className="so-redirect-kinds">
        <span className="field-label" id={`${uid}-to`}>
          Sends visitors to
        </span>
        {/* Focus starts here when the form opens on a redirect that already has an old address. */}
        <div ref={kindsRef}>
          <Segmented<Kind>
            radio
            full
            labelledBy={`${uid}-to`}
            value={draft.kind}
            onChange={(k) => (setError(null), setDraft({ ...draft, kind: k }))}
            options={[
              { value: 'page', label: 'A page' },
              { value: 'post', label: 'An entry', disabled: !posts.length },
              { value: 'path', label: 'An address' }
            ]}
          />
        </div>
      </div>
      {draft.kind === 'page' && (
        <Field label="Page" info="It follows the page wherever it moves." error={error?.field === 'target' ? error.message : undefined}>
          <select id={`${uid}-page`} className="select" value={draft.pageId} onChange={(e) => (setError(null), setDraft({ ...draft, pageId: e.target.value }))}>
            {!pages.some((p) => p.id === draft.pageId) && (
              <option value={draft.pageId} disabled>
                {draft.pageId ? 'The page it sent visitors to is gone: choose another' : 'Choose a page'}
              </option>
            )}
            {pages.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title} ({p.route})
              </option>
            ))}
          </select>
        </Field>
      )}
      {draft.kind === 'post' && (
        <Field label="Entry" info="It follows the entry wherever it moves." error={error?.field === 'target' ? error.message : undefined}>
          <select id={`${uid}-post`} className="select" value={draft.entryId} onChange={(e) => (setError(null), setDraft({ ...draft, entryId: e.target.value }))}>
            {!posts.some((p) => p.entry.id === draft.entryId) && (
              <option value={draft.entryId} disabled>
                {draft.entryId ? 'The entry it sent visitors to is gone: choose another' : 'Choose an entry'}
              </option>
            )}
            {groups.length > 1
              ? groups.map(([id, name, list]) => (
                  <optgroup key={id} label={name}>
                    {list.map((p) => (
                      <option key={p.entry.id} value={p.entry.id}>
                        {p.entry.title} ({p.route})
                      </option>
                    ))}
                  </optgroup>
                ))
              : posts.map((p) => (
                  <option key={p.entry.id} value={p.entry.id}>
                    {p.entry.title} ({p.route})
                  </option>
                ))}
          </select>
        </Field>
      )}
      {draft.kind === 'path' && (
        <Field label="Address" info="An address of this site, which may end in a query or a section (/pricing/?term=annual, /docs/#sign-in), or another site’s full https:// address." error={error?.field === 'to' ? error.message : undefined}>
          <input id={`${uid}-path`} className="input" value={draft.to} placeholder="/blog/ or https://shop.example.com/" onChange={(e) => (setError(null), setDraft({ ...draft, to: e.target.value }))} />
        </Field>
      )}
      <div className="so-redirect-kinds">
        <span className="field-label" id={`${uid}-status`}>
          Redirect type
        </span>
        <Segmented<'301' | '302'>
          radio
          full
          labelledBy={`${uid}-status`}
          describedBy={`${uid}-status-hint`}
          value={draft.temporary ? '302' : '301'}
          onChange={(v) => setDraft({ ...draft, temporary: v === '302' })}
          options={[
            { value: '301', label: 'Permanent (301)' },
            { value: '302', label: 'Temporary (302)' }
          ]}
        />
        <p className="field-hint" id={`${uid}-status-hint`}>{draft.temporary ? 'For now only: browsers and search engines keep asking for the old address.' : 'For a move that is here to stay: browsers and search engines remember it.'}</p>
      </div>
      <div className="so-redirect-actions">
        <button type="button" className="btn btn-sm" onClick={close}>
          Cancel
        </button>
        <button type="submit" className="btn btn-sm btn-primary">
          {draft.from === null ? 'Add redirect' : 'Save'}
        </button>
      </div>
    </form>
  );

  return (
    <div ref={root} className="so-redirects-fields">
      {/* A Node.js server reads no host's redirect rules: the server answers each old address itself (generator/host-redirects.ts). */}
      {runsOnNode(state.site) ? (
        <p className="faint so-redirects-node">The site is built as a Node.js server, so the server answers each old address with a permanent redirect (HTTP 301){list.some((r) => r.temporary) ? ', or a temporary one (302)' : ''}. No host rules are needed.</p>
      ) : (
        <Field label="Published on" info={HOST_HINTS[host]} hint={bound ? boundHostHint(bound) : HOST_LINES[host]}>
          <select id="site-redirect-host" className="select" value={host} onChange={(e) => void applyOps([{ type: 'site.update', redirectHost: e.target.value as RedirectHost }], 'Update site settings')}>
            {(['cloudflare', 'netlify', 'vercel', 'apache'] as const).map((h) => (
              <option key={h} value={h}>
                {HOST_LABELS[h]}
              </option>
            ))}
          </select>
        </Field>
      )}
      {/* How many there are, and the way to add one, above the list, where it stays in reach as the list grows. */}
      <div className="so-redirects-head">
        <span className={list.length ? 'so-redirects-count' : 'field-hint'}>{list.length ? `${list.length} ${list.length === 1 ? 'redirect' : 'redirects'}` : 'No redirects yet · moving a page adds one'}</span>
        {draft?.from !== null && (
          <button type="button" id="site-redirects-add" className="btn btn-sm" onClick={() => open(null)}>
            Add redirect
          </button>
        )}
      </div>
      {draft?.from === null && form}
      {list.length > 0 && (
        <ul className="so-redirects" aria-label="Redirects">
          {list.map((r) => {
            const where = destination(state, r, live.get(r.from));
            // A permanent one that leads through a temporary one is sent as temporary.
            const status = r.temporary ? 'Temporary (302)' : live.get(r.from)?.temporary ? 'Sent as temporary (302), through a temporary one' : 'Permanent (301)';
            const held = draftAt.get(r.from.toLowerCase());
            const found = findings(r.from);
            const tone = found.some((d) => d.severity === 'error') ? ' has-error' : found.length ? ' has-warning' : '';
            return (
              <li key={r.from} data-from={r.from} className={`so-redirect${tone}`}>
                <div className="so-redirect-main">
                  <div className="so-redirect-route">
                    <code>{r.from}</code> <span aria-hidden="true">→</span>
                    <span className="sr-only">sends visitors to</span> <span>{where.text}</span>
                  </div>
                  <div className="so-redirect-meta faint">
                    {r.custom ? 'Added by you' : 'Recorded when it moved'}
                    {status ? ` · ${status}` : ''}
                    {where.draft ? ' · to a draft, not exported yet' : ''}
                    {waiting.has(r.from) ? ` · not exported until a post is published in ${waiting.get(r.from)}` : ''}
                  </div>
                  {held && <div className="so-redirect-meta faint">Draft “{held.title}” takes it over once published</div>}
                  {/* A problem leads with its glyph, in its tone: never the card's colour alone. */}
                  {found.map((d, i) =>
                    d.severity === 'error' ? (
                      <div key={i} className="field-error">
                        {d.message}
                      </div>
                    ) : (
                      <div key={i} className="so-redirect-warning">
                        <TriangleAlert aria-hidden="true" />
                        <span>{d.message}</span>
                      </div>
                    )
                  )}
                </div>
                {draft?.from !== r.from && (
                  <div className="so-redirect-buttons">
                    <button type="button" className="btn btn-sm so-redirect-edit" aria-label={`Edit the redirect from ${r.from}`} onClick={() => open(r)}>
                      Edit
                    </button>
                    <button type="button" className="btn btn-sm" aria-label={`Remove the redirect from ${r.from}`} onClick={() => void remove(r.from)}>
                      Remove
                    </button>
                  </div>
                )}
                {draft?.from === r.from && form}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
