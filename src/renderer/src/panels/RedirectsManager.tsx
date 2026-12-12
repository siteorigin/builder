import { Fragment, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import type { ProjectState, SiteRedirect } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { isDraftEntry, isScheduledEntry, siteEntries, type SiteEntry } from '@shared/collections';
import { scheduledMoment } from '../lib/posts';
import {
  loopText,
  redirectRecords,
  redirectTargetKey,
  redirectTargetProblem,
  resolveRedirects,
  splitRedirectTarget,
  type LiveRedirect,
  type RedirectProblem
} from '@shared/redirects';
import { RSS_HREF } from '@shared/rss-files';
import { isDraftPage } from '@engine/published-state';
import { runsOnNode } from '@shared/deploy-target';
import { ArrowRight, CircleAlert, Search, TriangleAlert, X } from 'lucide-react';
import { Field, Segmented, useLockedFields } from '../components/ui';
import { WindowedRows, type WindowedRowsApi } from '../components/WindowedRows';
import { RedirectAddressTest, RedirectImportDialog } from './RedirectTools';
import { claimRefusals, commitOps, toast, undoAction } from '../store';
import { OPEN_SECTION_EVENT } from '../lib/open-section';
import { eachStateDay } from '@generator/collection-query';

/** The website's redirects, resolved once for each project state on each day. */
const resolvedOn = eachStateDay<ReturnType<typeof resolveRedirects>>();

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
type Finding = { site?: string; message: string; severity: string; code?: string };

/** What the old address field says about a file's address, which has no page to send visitors on from. */
const FILE_HINT_HOST =
  'The address as the old site had it, such as /old-services/: a full https:// address pasted here keeps its path. An old file, such as /brochure.pdf, is matched exactly as typed. Only your host’s redirect rules send it on, so a host that reads none (such as GitHub Pages) can’t.';
const FILE_HINT_NODE =
  'The address as the old site had it, such as /old-services/: a full https:// address pasted here keeps its path. An old file, such as /brochure.pdf, is matched exactly as typed.';
/** From this many redirects on, the list has a find box: fewer fit on a screen or two. */
const FIND_FROM = 8;
/** The new redirect's form, among the forms whose typing is kept while another one is open. */
const NEW = '\0new';
/** From this many rows on, only those in or near the view are in the page (#4551): a migration's hundreds stay quick. */
const WINDOW_FROM = 150;

/**
 * Where a redirect sends visitors: a page's or entry's title with its address, or the address typed, with whether it
 * ends at a draft the website leaves out, followed to its end (`live`), so an address, or a chain, that reaches a draft
 * says so too.
 */
function destination(
  state: ProjectState,
  entries: ReadonlyMap<string, SiteEntry>,
  r: SiteRedirect,
  live: LiveRedirect | undefined
): { title?: string; path?: string; gone?: string; draft: boolean; scheduled?: string } {
  const draft = !!live && (live.page ? isDraftPage(state, live.page) : live.entry ? isDraftEntry(live.entry.entry) : false);
  // A scheduled entry (#5504) is left out as a draft is, until the first publish after its time: said as such, by when.
  const at =
    draft && live?.entry && isScheduledEntry(live.entry.entry)
      ? scheduledMoment(live.entry.entry.publishAt, state.site.language)
      : undefined;
  if (r.pageId !== undefined) {
    const page = Object.hasOwn(state.pages, r.pageId) ? state.pages[r.pageId] : undefined;
    return page ? { title: page.title, path: page.route, draft } : { gone: 'A page that no longer exists', draft: false };
  }
  if (r.entryId !== undefined) {
    const entry = entries.get(r.entryId);
    return entry
      ? { title: entry.entry.title, path: entry.route, draft, ...(at !== undefined ? { scheduled: at } : {}) }
      : { gone: 'An entry that no longer exists', draft: false };
  }
  return { path: r.to ?? '', draft, ...(at !== undefined ? { scheduled: at } : {}) };
}

/** An address as a sentence names it: in the addresses' type, after the title of the page or entry there, if one is. */
function Address({ state, path }: { state: ProjectState; path: string }) {
  const key = path.toLowerCase();
  const title =
    Object.values(state.pages).find((p) => p.route.toLowerCase() === key)?.title ??
    siteEntries(state).find((e) => e.route.toLowerCase() === key)?.entry.title;
  return title !== undefined ? (
    <>
      {title} (<code>{path}</code>)
    </>
  ) : (
    <code>{path}</code>
  );
}

/** An address pasted whole (https://old.example.com/about/?p=1) as the old address it stands for: its path, with any query or section. */
function pathOf(text: string): string {
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) return text;
  try {
    const u = new URL(text);
    return `${u.pathname}${u.search}${u.hash}`;
  } catch {
    return text;
  }
}

/** `text` with what the find box matched in it marked, so a found row shows why it is there. */
function Marked({ text, words }: { text: string; words: string }): ReactNode {
  if (!words) return text;
  const low = text.toLowerCase();
  const parts: ReactNode[] = [];
  let from = 0;
  for (let at = low.indexOf(words); at >= 0; at = low.indexOf(words, from)) {
    parts.push(
      text.slice(from, at),
      <mark key={at} className="so-redirect-match">
        {text.slice(at, at + words.length)}
      </mark>
    );
    from = at + words.length;
  }
  return parts.length ? [...parts, text.slice(from)] : text;
}

const listed = (items: string[]) =>
  items.map((it, i) => (
    <Fragment key={it}>
      {i ? (i === items.length - 1 ? ' and ' : ', ') : ''}
      <code>{it}</code>
    </Fragment>
  ));

/**
 * What a problem Project health finds with a redirect comes to, said for its row: the row already names the old address
 * and that this is Site settings, so the lead says only what goes wrong and what to do. Project health's own words
 * (src/pipeline/validate.ts) stand for a problem this does not know.
 */
function problemLead(
  state: ProjectState,
  r: SiteRedirect,
  d: Finding,
  found: RedirectProblem | undefined,
  fix?: (to: string, temporary: boolean) => ReactNode
): ReactNode {
  switch (d.code) {
    case 'REDIRECT_SELF':
      return 'Sends visitors back to itself, so the website leaves it out. Send it somewhere else, or remove it.';
    case 'REDIRECT_LOOP':
      return found?.kind === 'loop' ? (
        <>
          Goes round a loop of old addresses (<code>{loopText(found.cycle, r.from)}</code>), so the website leaves it out. Send one of them
          to a page.
        </>
      ) : null;
    case 'REDIRECT_PATH_INVALID':
      return r.to !== undefined ? (
        <>
          <code>{r.to}</code> isn’t an address the site can have, so the website leaves this out until it is corrected.
        </>
      ) : null;
    case 'REDIRECT_PATH_MISSING':
      return found?.kind === 'missing' ? (
        <>
          The site has nothing at <code>{found.to}</code> yet, so the website leaves this out. Send it to an address the site has, or add a
          page there.
        </>
      ) : null;
    case 'REDIRECT_CHAIN':
      return found?.kind === 'chain' ? (
        <>
          The website sends visitors straight to <Address state={state} path={found.to} />, but only while {listed(found.via)}
          {found.hops > found.via.length ? ` and ${found.hops - found.via.length} more` : ''}{' '}
          {found.via.length + Math.max(0, found.hops - found.via.length) === 1 ? 'leads' : 'lead'} there.{' '}
          {fix ? fix(found.to, found.temporary === true) : 'Send it there directly'}
          {found.temporary ? ', as a temporary redirect (302),' : ''} so it keeps working if{' '}
          {found.hops === 1 ? 'that address changes' : 'one of those addresses changes'}.
        </>
      ) : null;
    case undefined:
      return null;
  }
  return null;
}

/**
 * Site settings, under Redirects: the old addresses the site keeps working, recorded when pages and posts move from an
 * address the website was exported with (or a published post's), or added by the author, each with where it sends
 * visitors and what Project health finds wrong with it. The head counts them and what needs attention, finds one in a
 * long list, and narrows it to the ones with a problem. The website carries every host's rules for them
 * (generator/host-redirects.ts), so there is no host to choose. Each change is one step of the history, so Undo takes it
 * back, and its notice offers that Undo.
 */
type Errors = Partial<Record<'from' | 'to' | 'target', ReactNode>>;

export function RedirectsFields({
  state,
  problems,
  revision
}: {
  state: ProjectState;
  problems: ReadonlyArray<Finding>;
  revision?: number;
}) {
  const uid = useId();
  const root = useRef<HTMLDivElement>(null);
  // Read-only (a project open to read only): redirects are found, read and tested, never imported, added, edited or
  // removed.
  const locked = useLockedFields();
  const [draft, setDraft] = useState<Draft | null>(null);
  // What is wrong with the form, at each field it is about: every one a save finds, not one at a time.
  const [error, setError] = useState<Errors>({});
  const [query, setQuery] = useState('');
  const [flaggedOnly, setFlaggedOnly] = useState(false);
  // Rows changed while the list is narrowed stay in view until the narrowing changes, as Visitor text keeps its wording.
  const [held, setHeld] = useState<ReadonlySet<string>>(new Set());
  // What the status line says once the list is whole again.
  const [said, setSaid] = useState('');
  // Where each row stood (error first) when the list was narrowed to the ones that need attention.
  const ranks = useRef(new Map<string, number>());
  const latched = useRef({ finds: false, filters: false });
  const kindsRef = useRef<HTMLDivElement>(null);
  // Import redirects (a dialog) and Test an address (under the head), each open or not.
  const [importing, setImporting] = useState(false);
  const [testing, setTesting] = useState(false);
  // A long list puts only the rows in view in the page (WindowedRows), in Site settings' scroller, with these kept there
  // wherever it is scrolled: the row focus is in, and the row Project health, Chat or the command menu asks for.
  const rowsApi = useRef<WindowedRowsApi | null>(null);
  const [scrollBox, setScrollBox] = useState<HTMLElement | null>(null);
  // Only while the Redirects group shows: Site settings keeps a group it has shown in the page, hidden, and a hidden list
  // must not move with (or hold the scroll anchoring of) the scroller another group is using.
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const update = () => setScrollBox(el.getClientRects().length ? el.closest<HTMLElement>('.ssv-scroll') : null);
    update();
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    ro?.observe(el);
    return () => ro?.disconnect();
  }, []);
  const scroller = useMemo(() => ({ current: scrollBox }), [scrollBox]);
  const [focusRow, setFocusRow] = useState<string | null>(null);
  const [askedRow, setAskedRow] = useState<string | null>(null);
  // The first redirect that needs attention, in the list's order, which Project health asks for.
  const flaggedFirst = useRef<string | null>(null);
  // A form opened on an existing redirect starts on where it sends visitors (a new one starts on its old address).
  const editing = draft && draft.from !== null ? draft.from : null;
  useEffect(() => {
    if (editing === null) return;
    // The whole form in view where it fits (its Save included), clear of the head, then focus without a second scroll.
    kindsRef.current?.closest('.so-redirect')?.scrollIntoView({ block: 'nearest' });
    kindsRef.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus({ preventScroll: true });
  }, [editing]);
  // Project health, Chat and the command menu open this section at a row (lib/site-settings.ts): the whole list shows
  // first, so a row the find box or the filter hides can be reached.
  useEffect(() => {
    const reveal = (e: Event) => {
      const detail = (e as CustomEvent<{ id?: string; focus?: string }>).detail;
      if (detail?.id !== 'site-redirects') return;
      ranks.current.clear();
      // The row it asks for is put in the page, wherever a long list is scrolled: one named by its old address (as
      // CSS.escape wrote it), else the first that needs attention (lib/site-settings.ts). All of it is in the page before
      // the caller looks for the control, in this same frame: never a row the list showed before it was made whole.
      const named = /\[data-from="((?:[^"\\]|\\.)*)"\]/
        .exec(detail.focus ?? '')?.[1]
        ?.replace(/\\([0-9a-f]{1,6}) ?|\\(.)/gi, (_, hex: string | undefined, ch: string | undefined) =>
          hex ? String.fromCodePoint(parseInt(hex, 16)) : (ch ?? '')
        );
      flushSync(() => {
        setQuery('');
        setFlaggedOnly(false);
        setHeld(new Set());
        setAskedRow(named ?? (/has-error|has-warning/.test(detail.focus ?? '') ? (flaggedFirst.current ?? null) : null));
      });
    };
    window.addEventListener(OPEN_SECTION_EVENT, reveal);
    return () => window.removeEventListener(OPEN_SECTION_EVENT, reveal);
  }, []);
  const list = redirectRecords(state);
  // Worked out once per project state and day (#4227: a term's archive may wait on another), never per keystroke in the
  // form, as the website has them: one kept at a draft's address still sends visitors on.
  const resolved = resolvedOn(state, () => resolveRedirects(state, 'website'));
  const live = useMemo(() => new Map(resolved.live.map((r) => [r.from, r])), [resolved]);
  const resolvedProblems = useMemo(() => new Map(resolved.problems.map((p) => [`${p.kind}:${p.from}`, p])), [resolved]);
  // The old addresses waiting for a term's archive to have a published post, with that archive's address (#2784).
  const waiting = useMemo(
    () => new Map(resolved.problems.flatMap((p) => (p.kind === 'pending' ? [[p.from, p.to] as const] : []))),
    [resolved]
  );
  // The drafts by address: one at an old address takes it over once it is published (#1363).
  const draftAt = useMemo(
    () => new Map(Object.values(state.pages).flatMap((p) => (isDraftPage(state, p) ? [[p.route.toLowerCase(), p] as const] : []))),
    [state]
  );
  // What the project is now, for a save that comes back refused after it has moved on.
  const now = useRef({ state, revision });
  now.current = { state, revision };
  // The form open now, how many times one has been opened, and what was typed in the ones left open for another.
  const shown = useRef(draft);
  shown.current = draft;
  const openings = useRef(0);
  const kept = useRef(new Map<string, Draft>());
  const pages = state.site.pageOrder.filter((id) => Object.hasOwn(state.pages, id)).map((id) => state.pages[id]);
  // Worked out once per project state: a list of hundreds reads them per row.
  const posts = useMemo(() => siteEntries(state), [state]);
  const entryById = useMemo(() => new Map(posts.map((p) => [p.entry.id, p])), [posts]);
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
  const findingsBySite = useMemo(() => {
    const by = new Map<string, Finding[]>();
    for (const d of problems) if (d.site?.startsWith('redirect:')) by.set(d.site, [...(by.get(d.site) ?? []), d]);
    return by;
  }, [problems]);
  const findings = (from: string) => findingsBySite.get(`redirect:${from}`) ?? [];
  // A finding about the whole list (more rules than a host reads), said above it.
  const general = problems.filter((d) => d.site === 'redirect:');
  // A redirect to a page or entry that is gone is left out too: Project health says so without naming its row, so the
  // row says it here, as an error.
  const goneOf = (r: SiteRedirect) =>
    (r.pageId !== undefined && !Object.hasOwn(state.pages, r.pageId)) || (r.entryId !== undefined && !entryById.has(r.entryId));
  const severityOf = (r: SiteRedirect) => {
    const found = findings(r.from);
    return goneOf(r) || found.some((d) => d.severity === 'error') ? 'error' : found.length ? 'warning' : null;
  };
  // Not one open in its form, which has no Edit button to focus.
  flaggedFirst.current = list.find((r) => r.from !== editing && severityOf(r))?.from ?? null;
  /** A row's element, put in the page first when a long list has left it out, so a control in it can take focus. */
  const rowEl = (from: string) =>
    rowsApi.current?.reveal(from) ?? root.current?.querySelector<HTMLElement>(`[data-from="${CSS.escape(from)}"]`) ?? null;

  // The list as the find box and the filter narrow it: the old address, where it goes (its title and address), and
  // for a page or entry, its address now. An old site's full address finds its old address by its path.
  const words = query.trim().toLowerCase();
  // An address pasted whole is looked for by its path (not by "/" alone, which every address has).
  const pathed = pathOf(query.trim()).split(/[?#]/)[0].toLowerCase();
  const wordsPath = pathed !== words && pathed !== '/' ? pathed : '';
  const narrowed = !!words || flaggedOnly;
  const matches = (r: SiteRedirect) => {
    if (!words) return true;
    const where = destination(state, entryById, r, live.get(r.from));
    return (
      [r.from, where.title, where.path, where.gone].some((t) => t?.toLowerCase().includes(words)) ||
      (!!wordsPath && [r.from, where.path?.startsWith('/') ? where.path : undefined].some((t) => t?.toLowerCase().includes(wordsPath)))
    );
  };
  // What needs attention among the ones the words find: the head's tallies and the filter count what is in reach.
  const inReach = list.filter(matches);
  const errorRows = inReach.filter((r) => severityOf(r) === 'error').length;
  const warningRows = inReach.filter((r) => severityOf(r) === 'warning').length;
  const flagged = errorRows + warningRows;
  // The rows that need attention lead with the ones the website leaves out (errors), each group in the list's order, by
  // where they stood when the list was narrowed, so a row fixed meanwhile keeps its place.
  // Errors, then warnings the website leaves out (an address the site lacks), then the rest (a chain that still works).
  const rankOf = (r: SiteRedirect) =>
    ranks.current.get(r.from) ??
    ranks.current
      .set(r.from, severityOf(r) === 'error' ? 0 : findings(r.from).some((d) => d.code === 'REDIRECT_PATH_MISSING') ? 1 : 2)
      .get(r.from)!;
  const rows = list.filter((r) => {
    // A row changed while narrowed, or open in the form, stays in view.
    if (held.has(r.from) || r.from === editing) return true;
    if (flaggedOnly && !severityOf(r)) return false;
    return matches(r);
  });
  if (flaggedOnly) rows.sort((a, b) => rankOf(a) - rankOf(b));
  // Rows kept in view that the find box or the filter would leave out now: said under the head, as Visitor text does.
  const keptInView = rows.some((r) => held.has(r.from) && r.from !== editing && ((flaggedOnly && !severityOf(r)) || !matches(r)));
  const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  const narrow = (next: { query?: string; flaggedOnly?: boolean }) => {
    setHeld(new Set());
    ranks.current.clear();
    if (next.query !== undefined) setQuery(next.query);
    if (next.flaggedOnly !== undefined) setFlaggedOnly(next.flaggedOnly);
    // The whole list back is said too, not only a narrowed one.
    const q = next.query ?? query;
    const f = next.flaggedOnly ?? flaggedOnly;
    // Narrowed from deep in the list, the results start under the head, not somewhere above the fold.
    requestAnimationFrame(() => {
      const card = root.current?.closest<HTMLElement>('.ssv-card');
      const scroller = card?.closest<HTMLElement>('.ssv-scroll');
      if (card && scroller && card.getBoundingClientRect().top < scroller.getBoundingClientRect().top)
        card.scrollIntoView({ block: 'start' });
    });
    setSaid(!q.trim() && !f ? `All ${count(list.length, 'redirect')} shown.` : '');
  };
  const findRef = useRef<HTMLInputElement>(null);
  /** Focus the find box, or Add redirect once the find box is gone with what it narrowed. */
  const toFind = () =>
    requestAnimationFrame(() => (findRef.current ?? root.current?.querySelector<HTMLElement>('#site-redirects-add'))?.focus());
  const showAll = () => {
    narrow({ query: '', flaggedOnly: false });
    toFind();
  };

  /** Focus where the author was once the form goes: the row's Edit button, or Add redirect. */
  const refocus = (from: string | null) =>
    requestAnimationFrame(() =>
      (
        (from === null ? null : rowEl(from)?.querySelector<HTMLElement>('.so-redirect-edit')) ??
        root.current?.querySelector<HTMLElement>('#site-redirects-add')
      )?.focus()
    );
  const keyOf = (d: Draft) => d.from ?? NEW;
  /** Close the form; what was typed in it is let go (Cancel, a save). */
  const close = () => {
    const from = draft?.from ?? null;
    if (draft) kept.current.delete(keyOf(draft));
    setDraft(null);
    setError({});
    setSaid('');
    refocus(from);
  };
  // A redirect taken away while its form is open (Undo, another window) closes the form, focus going to Add redirect.
  useEffect(() => {
    if (editing !== null && !list.some((r) => r.from === editing)) close();
  });
  const open = (r: SiteRedirect | null, typed = '') => {
    // The form open now keeps what was typed in it, offered again when it opens next (a new one, only once it has some).
    if (
      draft &&
      (draft.from !== null ||
        draft.typed.trim() ||
        draft.pageId ||
        draft.entryId ||
        draft.to.trim() ||
        draft.temporary ||
        draft.kind !== 'page')
    )
      kept.current.set(keyOf(draft), draft);
    const was = r ? JSON.stringify(r) : undefined;
    const back = kept.current.get(r?.from ?? NEW);
    kept.current.delete(r?.from ?? NEW);
    // Kept only while the redirect is as it was: one changed or removed meanwhile opens as it is now.
    if (back && back.was === was && !typed) {
      const bad = back.kind === 'path' && back.to.trim() ? redirectTargetProblem(back.to.trim()) : null;
      const gone = r && goneOf(r) && back.kind !== 'path' && (back.kind === 'page' ? back.pageId === r.pageId : back.entryId === r.entryId);
      setError(
        bad
          ? { to: bad }
          : gone
            ? { target: `The ${back.kind === 'post' ? 'entry' : 'page'} it sent visitors to no longer exists. Choose another.` }
            : {}
      );
      setDraft({ ...back, opened: ++openings.current });
      return;
    }
    const kind: Kind = !r ? 'page' : r.pageId !== undefined ? 'page' : r.entryId !== undefined ? 'post' : 'path';
    // A redirect that sends visitors to an address the site can't have, or to a page or entry that is gone, opens
    // saying so at the field that fixes it.
    const bad = r?.to !== undefined ? redirectTargetProblem(r.to) : null;
    setError(
      bad
        ? { to: bad }
        : r && goneOf(r)
          ? { target: `The ${kind === 'post' ? 'entry' : 'page'} it sent visitors to no longer exists. Choose another.` }
          : {}
    );
    // A new one starts on no page and no entry: the author chooses where it goes, never Home by default.
    setDraft({
      from: r?.from ?? null,
      typed,
      kind,
      pageId: r?.pageId ?? '',
      entryId: r?.entryId ?? '',
      to: r?.to ?? '',
      temporary: r?.temporary === true,
      revision,
      was,
      opened: ++openings.current
    });
  };
  /** Refuse the form, each field with what is wrong at it, and take the author to the first. */
  const refuse = (found: Errors, kind: Kind) => {
    setError(found);
    const field = found.from ? 'from' : found.to ? 'to' : 'target';
    const id = field === 'from' ? `${uid}-from` : field === 'to' ? `${uid}-path` : kind === 'post' ? `${uid}-post` : `${uid}-page`;
    // Focus already on that field moves nowhere, so nothing would be read: the status line says it then, and says how
    // many fields need a change when there is more than one.
    const n = Object.keys(found).length;
    const first = found[field];
    setSaid(
      n > 1
        ? `${n} fields need a change.`
        : document.activeElement?.id === id
          ? typeof first === 'string'
            ? first
            : 'That old address already has a redirect.'
          : ''
    );
    requestAnimationFrame(() => document.getElementById(id)?.focus());
  };
  /** Let one field's error go, as the author changes that field. */
  const clear = (...fields: (keyof Errors)[]) => (
    setSaid(''),
    setError((e) =>
      fields.some((f) => f in e) ? Object.fromEntries(Object.entries(e).filter(([f]) => !fields.includes(f as keyof Errors))) : e
    )
  );
  const save = async () => {
    if (!draft) return;
    // An address pasted whole (from the old site, or this one's) is taken for its path, as the field shows it on paste.
    const typed = pathOf(draft.typed.trim());
    const to = draft.to.trim();
    const found: Errors = {};
    const from = draft.from ?? (typed.startsWith('/') ? typed : `/${typed}`);
    if (draft.from === null && !typed) found.from = 'Type the old address, such as /old-services/.';
    else if (draft.from === null) {
      // One already kept is changed rather than added again: the form for it is a click away, and this one is kept.
      const key = from.toLowerCase().replace(/\/?$/, '/');
      const same = list.find((r) => r.from.toLowerCase().replace(/\/?$/, '/') === key);
      if (same)
        found.from = (
          <>
            <code>{same.from}</code> already has a redirect.{' '}
            <button
              type="button"
              className="link-btn"
              // The new one is let go: its address is that one's, so there is nothing to come back to.
              onClick={() => {
                open(same);
                kept.current.delete(NEW);
              }}
            >
              Change that one
            </button>
          </>
        );
    }
    // An empty address is never taken for Home.
    if (draft.kind === 'path' && !to)
      found.to = 'Type the address it sends visitors to, such as /blog/, / for Home, or https://shop.example.com/.';
    // A page or post not chosen, or gone, is never saved as the destination: the form asks for one.
    if (draft.kind === 'page' && !pages.some((p) => p.id === draft.pageId))
      found.target = draft.pageId ? 'Choose the page it sends visitors to now.' : 'Choose the page it sends visitors to.';
    if (draft.kind === 'post' && !posts.some((p) => p.entry.id === draft.entryId))
      found.target = draft.entryId ? 'Choose the entry it sends visitors to now.' : 'Choose the entry it sends visitors to.';
    if (Object.keys(found).length) return refuse(found, draft.kind);
    // A query or section alone is not taken for Home's: it is refused, asking for the address it follows.
    const target =
      draft.kind === 'page'
        ? { pageId: draft.pageId }
        : draft.kind === 'post'
          ? { entryId: draft.entryId }
          : { to: /^[/?#]/.test(to) || /^[a-z][a-z0-9+.-]*:/i.test(to) ? to : `/${to}` };
    const op: EditOperation =
      draft.from === null
        ? { type: 'redirect.add', from, ...target, ...(draft.temporary ? { temporary: true } : {}) }
        : { type: 'redirect.update', from: draft.from, ...target, temporary: draft.temporary };
    // A refusal is said at the field it is about: the old address for one about that, else where it goes.
    const destField = draft.kind === 'path' ? 'to' : 'target';
    const sink = (e: { message: string }) => {
      if (shown.current?.opened !== draft.opened) return false;
      const aboutFrom = draft.from === null && /old address|home page address|already sends visitors on|is the address of/i.test(e.message);
      refuse({ [aboutFrom ? 'from' : destField]: e.message }, draft.kind);
      return true;
    };
    // Against the project as it was when the form opened: a redirect removed and made again meanwhile is not changed.
    const done = await claimRefusals(sink, () =>
      commitOps([op], draft.from === null ? 'Add redirect' : 'Change redirect', undefined, draft.revision)
    );
    if (done) {
      toast(draft.from === null ? `Added a redirect from ${from}.` : `Saved the redirect from ${draft.from}.`, 'info', undoAction(done));
      // A row changed while the list is narrowed stays in view, so focus can go back to it.
      if (narrowed) setHeld((h) => new Set([...h, from]));
    }
    // The list shows the change before the save is answered (on a slow disk, long before), so the author may already
    // have opened another redirect's form: that one stays open.
    if (shown.current?.opened !== draft.opened) return;
    if (done) close();
    // Refused, the form stays as typed, and saving again checks it against the project as it is now, which the list
    // shows; unless the redirect it changes was itself changed or removed meanwhile: then the form closes on it.
    else if (draft.from !== null && JSON.stringify(redirectRecords(now.current.state).find((r) => r.from === draft.from)) !== draft.was)
      close();
    else setDraft((d) => d && { ...d, revision: now.current.revision });
  };
  const remove = async (from: string) => {
    // Focus goes on to the next row (the one before, for the last), else to Add redirect, never to the top of the list.
    const at = rows.findIndex((r) => r.from === from);
    const next = rows[at + 1] ?? rows[at - 1];
    const r = await commitOps([{ type: 'redirect.remove', from }], 'Remove redirect', undefined, revision);
    if (!r) return;
    // Removed from its own form: the form goes with it.
    kept.current.delete(from);
    if (shown.current?.from === from) {
      setDraft(null);
      setError({});
    }
    toast(`Removed the redirect from ${from}.`, 'info', undoAction(r));
    requestAnimationFrame(() =>
      (
        (next ? rowEl(next.from)?.querySelector<HTMLElement>('.so-redirect-edit') : null) ??
        root.current?.querySelector<HTMLElement>('#site-redirects-add, .so-redirect-form input, .so-redirect-find input')
      )?.focus()
    );
  };

  /** A chain's repair, which the list already knows: send the old address straight to where visitors land. */
  const sendDirect = async (r: SiteRedirect, to: string, temporary: boolean) => {
    const key = to.toLowerCase();
    const page = pages.find((p) => p.route.toLowerCase() === key);
    const entry = page ? undefined : posts.find((p) => p.route.toLowerCase() === key);
    const target = page ? { pageId: page.id } : entry ? { entryId: entry.entry.id } : { to };
    const done = await commitOps(
      [{ type: 'redirect.update', from: r.from, ...target, temporary: temporary || r.temporary === true }],
      'Change redirect',
      undefined,
      revision
    );
    if (!done) return;
    toast(`Sent ${r.from} straight to ${page?.title ?? entry?.entry.title ?? to}.`, 'info', undoAction(done));
    if (narrowed) setHeld((h) => new Set([...h, r.from]));
    refocus(r.from);
  };
  // Where a typed address would leave the redirect out (nothing there yet, or a loop), said under it before it is saved,
  // worked out as the website will: a redirect to a page still to be made can be saved deliberately.
  const typedTo = draft?.kind === 'path' ? draft.to.trim() : '';
  // The old address it is checked from: the one typed for a new redirect (as it will be saved), else a stand-in.
  const typedFrom = draft
    ? (draft.from ??
      (() => {
        const t = pathOf(draft.typed.trim());
        return t ? (t.startsWith('/') ? t : `/${t}`) : null;
      })())
    : null;
  const leftOut = useMemo(() => {
    if (!typedTo || /^[a-z][a-z0-9+.-]*:/i.test(typedTo)) return null;
    const { path, query: q, hash } = splitRedirectTarget(/^[/?#]/.test(typedTo) ? typedTo : `/${typedTo}`);
    const to = `${path.endsWith('/') || /\.[a-z0-9]+$/i.test(path) ? path : `${path}/`}${q}${hash}`;
    if (redirectTargetProblem(to)) return null;
    const from = typedFrom ?? '/so-redirect-being-added/';
    // Sent to itself, it is left out as a loop.
    if (from.toLowerCase().replace(/\/?$/, '/') === to.toLowerCase()) return { kind: 'loop' as const };
    const others = redirectRecords(state).filter((r) => r.from !== from);
    // A half-typed old address the resolver can't take says nothing here: the save checks it.
    let probe: ReturnType<typeof resolveRedirects>;
    try {
      probe = resolveRedirects({ ...state, site: { ...state.site, redirects: [...others, { from, custom: true, to }] } }, 'website');
    } catch {
      return null;
    }
    const p = probe.problems.find((x) => x.from === from);
    return p?.kind === 'missing' ? { kind: 'missing' as const, to: p.to } : p?.kind === 'loop' ? { kind: 'loop' as const } : null;
  }, [state, typedTo, typedFrom]);
  // The warning appears while focus is in the field, so the status line says it too.
  const leftOutKey = leftOut ? (leftOut.kind === 'missing' ? leftOut.to : 'loop') : '';
  useEffect(() => {
    if (leftOutKey)
      setSaid(
        leftOutKey === 'loop'
          ? 'That address leads back round to this one, so the website will leave the redirect out.'
          : `The site has nothing at ${leftOutKey} yet, so the website will leave this redirect out until something is there.`
      );
  }, [leftOutKey]);
  // A draft, or a scheduled entry (#5504), says so first, so a narrow picker that clips the label never hides it.
  const label = (title: string, route: string, draftOnly: boolean, scheduled = false) =>
    `${scheduled ? 'Scheduled: ' : draftOnly ? 'Draft: ' : ''}${title} (${route})`;
  const chosenEntry = draft?.kind === 'post' ? posts.find((p) => p.entry.id === draft.entryId) : undefined;
  const form = draft && (
    <form
      className={`so-redirect-form${draft.from === null ? ' is-new' : ''}`}
      aria-label={draft.from === null ? 'New redirect' : `Where ${draft.from} sends visitors`}
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
      // Escape closes the form, not Site settings around it.
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || e.nativeEvent.isComposing) return;
        e.preventDefault();
        e.stopPropagation();
        close();
      }}
    >
      {draft.from === null ? (
        <>
          <h3 className="so-redirect-form-title">New redirect</h3>
          <Field label="Old address" info={runsOnNode(state.site) ? FILE_HINT_NODE : FILE_HINT_HOST} error={error.from}>
            <input
              id={`${uid}-from`}
              className="input so-redirect-path-input"
              value={draft.typed}
              placeholder="/old-services/ or /about.html"
              autoFocus
              spellCheck={false}
              onChange={(e) => (clear('from'), setDraft({ ...draft, typed: e.target.value }))}
              // Typed or dropped whole, it shows as its path once the author moves on, as a paste does at once.
              onBlur={() => {
                const path = pathOf(draft.typed.trim());
                if (path !== draft.typed.trim()) setDraft({ ...draft, typed: path });
              }}
              // An address pasted whole shows as the old address it saves: its path, with any query or section.
              onPaste={(e) => {
                const text = e.clipboardData.getData('text').trim();
                const path = pathOf(text);
                if (path === text) return;
                e.preventDefault();
                clear('from');
                setDraft({ ...draft, typed: path });
              }}
            />
          </Field>
        </>
      ) : (
        <p className="field-hint so-redirect-form-note" id={`${uid}-edit-note`}>
          The old address stays as it is. To change it, remove this redirect and add a new one.
        </p>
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
            // Focus starts here on an existing redirect, past the note on its old address: the note is read with it.
            describedBy={draft.from === null ? undefined : `${uid}-edit-note`}
            value={draft.kind}
            onChange={(k) => (clear('to', 'target'), setDraft({ ...draft, kind: k }))}
            options={[
              { value: 'page', label: 'A page' },
              {
                value: 'post',
                label: 'An entry',
                disabled: !posts.length,
                title: posts.length ? undefined : 'The site has no posts or other entries yet.'
              },
              { value: 'path', label: 'An address' }
            ]}
          />
        </div>
      </div>
      {draft.kind === 'page' && (
        <Field
          label="Page"
          info="It follows the page wherever it moves."
          error={error.target}
          hint={
            pages.some((p) => p.id === draft.pageId && isDraftPage(state, p))
              ? 'A draft: the website leaves this redirect out until the page is published.'
              : undefined
          }
        >
          <select
            id={`${uid}-page`}
            className="select"
            value={draft.pageId}
            onChange={(e) => (clear('target'), setDraft({ ...draft, pageId: e.target.value }))}
          >
            {!pages.some((p) => p.id === draft.pageId) && (
              <option value={draft.pageId} disabled>
                {draft.pageId ? 'The page it sent visitors to is gone: choose another' : 'Choose a page'}
              </option>
            )}
            {pages.map((p) => (
              <option key={p.id} value={p.id}>
                {label(p.title, p.route, isDraftPage(state, p))}
              </option>
            ))}
          </select>
        </Field>
      )}
      {draft.kind === 'post' && (
        <Field
          label="Entry"
          info="It follows the entry wherever it moves."
          error={error.target}
          hint={
            chosenEntry && isScheduledEntry(chosenEntry.entry)
              ? `Scheduled: the website leaves this redirect out until the first publish after ${scheduledMoment(chosenEntry.entry.publishAt, state.site.language)}.`
              : chosenEntry && isDraftEntry(chosenEntry.entry)
                ? 'A draft: the website leaves this redirect out until the entry is published.'
                : undefined
          }
        >
          <select
            id={`${uid}-post`}
            className="select"
            value={draft.entryId}
            onChange={(e) => (clear('target'), setDraft({ ...draft, entryId: e.target.value }))}
          >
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
                        {label(p.entry.title, p.route, isDraftEntry(p.entry), isScheduledEntry(p.entry))}
                      </option>
                    ))}
                  </optgroup>
                ))
              : posts.map((p) => (
                  <option key={p.entry.id} value={p.entry.id}>
                    {label(p.entry.title, p.route, isDraftEntry(p.entry), isScheduledEntry(p.entry))}
                  </option>
                ))}
          </select>
        </Field>
      )}
      {draft.kind === 'path' && (
        <Field
          label="Address"
          info="An address of this site, which may end in a query or a section (/pricing/?term=annual, /docs/#sign-in), or another site’s full https:// address."
          error={error.to}
          hint={
            leftOut && (
              <span className={`so-redirect-left-out is-${leftOut.kind === 'loop' ? 'error' : 'warning'}`}>
                {leftOut.kind === 'loop' ? <CircleAlert aria-hidden="true" /> : <TriangleAlert aria-hidden="true" />}
                <span>
                  {leftOut.kind === 'missing' ? (
                    <>
                      The site has nothing at <code>{leftOut.to}</code> yet, so the website will leave this redirect out until something is
                      there.
                    </>
                  ) : (
                    'That address leads back round to this one, so the website will leave the redirect out.'
                  )}
                </span>
              </span>
            )
          }
        >
          <input
            id={`${uid}-path`}
            className="input so-redirect-path-input"
            value={draft.to}
            placeholder="/blog/ or https://shop.example.com/"
            spellCheck={false}
            onChange={(e) => (clear('to'), setDraft({ ...draft, to: e.target.value }))}
          />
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
        <p className="field-hint so-redirect-type-hint" id={`${uid}-status-hint`}>
          {draft.temporary
            ? 'For a short while, such as a promotion: search engines may keep the old address listed. It stays until you change or remove it.'
            : 'For a lasting move: search engines come to list the new address in place of the old one.'}
        </p>
      </div>
      <div className="so-redirect-actions">
        {/* The old address can't change here: removing it is the way, so it is in reach without cancelling first. */}
        {draft.from !== null && (
          <button
            type="button"
            className="btn btn-sm btn-ghost so-redirect-form-remove"
            aria-label={`Remove the redirect from ${draft.from}`}
            onClick={() => void remove(draft.from!)}
          >
            Remove
          </button>
        )}
        <button type="button" className="btn btn-sm" onClick={close}>
          Cancel
        </button>
        <button type="submit" className="btn btn-sm btn-primary">
          {draft.from === null ? 'Add redirect' : 'Save'}
        </button>
      </div>
    </form>
  );

  // The find box stays while it narrows the list, even once removals take it under the count it shows from.
  // Once shown, the find box and the filter stay while the section is open, so neither leaves the head (with focus in
  // it) as removals take the list under the find box's count or fix the last problem.
  const finds = (latched.current.finds ||= list.length >= FIND_FROM || !!query);
  // The filter is there whenever something needs attention, however short the list.
  const filters = (latched.current.filters ||= list.some((r) => severityOf(r)) || flaggedOnly);
  // How many are listed: of how many, while the list is narrowed.
  // What the find box holds, when it is an old address: the redirect already kept there, if one is.
  const sought =
    /^(\/|[a-z][a-z0-9+.-]*:\/\/)/i.test(query.trim()) && pathOf(query.trim()) !== '/'
      ? (() => {
          const path = pathOf(query.trim());
          const key = path.split(/[?#]/)[0].toLowerCase().replace(/\/?$/, '/');
          return { path, has: list.find((r) => r.from.toLowerCase().replace(/\/?$/, '/') === key) };
        })()
      : null;
  const shownText = narrowed ? `${rows.length} of ${count(list.length, 'redirect')}` : count(list.length, 'redirect');
  const byFrom = new Map(rows.map((r) => [r.from, r]));
  const posOf = new Map(rows.map((r, i) => [r.from, i]));
  const tabbable = (row: HTMLElement) =>
    [...row.querySelectorAll<HTMLElement>('button, input, select, textarea, a[href], [tabindex]')].filter(
      (el) => el.tabIndex >= 0 && !(el as HTMLButtonElement).disabled && el.getClientRects().length
    );
  /**
   * Tab from a row's last control (Shift+Tab from its first) goes on to the next row's (the one before's) when a long
   * list has left that row out of the page, rather than past every row it left out.
   */
  const onListKey = (e: KeyboardEvent) => {
    if (e.key !== 'Tab' || e.altKey || e.ctrlKey || e.metaKey || rows.length < WINDOW_FROM) return;
    const row = (e.target as HTMLElement).closest<HTMLElement>('[data-row]');
    const at = row ? posOf.get(row.dataset.row!) : undefined;
    if (!row || at === undefined) return;
    const own = tabbable(row);
    if (own[e.shiftKey ? 0 : own.length - 1] !== e.target) return;
    const next = rows[at + (e.shiftKey ? -1 : 1)];
    const sibling = (e.shiftKey ? row.previousElementSibling : row.nextElementSibling) as HTMLElement | null;
    if (!next || sibling?.dataset.row === next.from) return;
    const el = rowEl(next.from);
    const to = el && tabbable(el)[e.shiftKey ? tabbable(el).length - 1 : 0];
    if (!to) return;
    e.preventDefault();
    to.focus();
  };
  /** One redirect's row: where it sends visitors, whether it ships, who added it, what needs attention, and its form. */
  const rowOf = (r: SiteRedirect) => {
    const where = destination(state, entryById, r, live.get(r.from));
    const throughTemporary = !r.temporary && live.get(r.from)?.temporary;
    const heir = draftAt.get(r.from.toLowerCase());
    const found = findings(r.from);
    const severity = severityOf(r);
    const isEditing = draft?.from === r.from;
    // While the form is open, its Address field says what is wrong with the address: the row does not say it too,
    // nor bring it back as the author types. A gone page or entry is said here, as Project health names no row.
    const leads: Finding[] = [
      ...(goneOf(r) && !isEditing
        ? [
            {
              severity: 'error',
              code: 'REDIRECT_TARGET',
              message: `The ${r.pageId !== undefined ? 'page' : 'entry'} it sent visitors to no longer exists, so the website leaves this out. Choose another one with Edit.`
            }
          ]
        : []),
      // An address typed in the form is checked under it (invalid, nothing there, a loop): those leads wait.
      ...(isEditing
        ? found.filter(
            (d) =>
              d.code !== 'REDIRECT_PATH_INVALID' &&
              !(draft?.kind === 'path' && (d.code === 'REDIRECT_PATH_MISSING' || d.code === 'REDIRECT_LOOP'))
          )
        : found)
    ];
    // An open row is ringed for what it still says; what its form says at a field is said there, never by a
    // ring alone.
    const shownSeverity = isEditing ? (leads.some((d) => d.severity === 'error') ? 'error' : leads.length ? 'warning' : null) : severity;
    const tone = shownSeverity === 'error' ? ' has-error' : shownSeverity ? ' has-warning' : '';
    return (
      <div
        key={r.from}
        role="listitem"
        aria-posinset={(posOf.get(r.from) ?? 0) + 1}
        aria-setsize={rows.length}
        data-row={r.from}
        data-from={r.from}
        className={`so-redirect${tone}${isEditing ? ' is-editing' : ''}`}
      >
        <div className="so-redirect-main">
          <div className="so-redirect-route">
            <code className="so-redirect-from">
              <Marked text={r.from} words={!words || r.from.toLowerCase().includes(words) ? words : wordsPath} />
            </code>
            <span className="so-redirect-to">
              <ArrowRight className="so-redirect-arrow" aria-hidden="true" />
              <span className="sr-only">sends visitors to</span>
              <span className={`so-redirect-dest${where.title === undefined && !where.gone ? ' is-path' : ''}`}>
                {where.gone ? (
                  <span className="so-redirect-gone">{where.gone}</span>
                ) : where.title !== undefined ? (
                  <>
                    <Marked text={where.title} words={words} />{' '}
                    {/* Home's address alone reads as a stray slash: in brackets, as a sentence names it. */}
                    {where.path === '/' ? (
                      <span className="so-redirect-root">
                        (<code>/</code>)
                      </span>
                    ) : (
                      <code>
                        <Marked
                          text={where.path ?? ''}
                          words={!words || (where.path ?? '').toLowerCase().includes(words) ? words : wordsPath}
                        />
                      </code>
                    )}
                  </>
                ) : (
                  <code>
                    <Marked
                      text={where.path ?? ''}
                      words={!words || (where.path ?? '').toLowerCase().includes(words) ? words : wordsPath}
                    />
                  </code>
                )}
              </span>
            </span>
          </div>
          {/* Whether it ships leads: an author scanning for what is held back never reads past who added it. */}
          {(where.draft || waiting.has(r.from)) && (
            <div className="so-redirect-meta so-redirect-held">
              {where.scheduled
                ? `Not exported until the first publish after ${where.scheduled}, the time the entry it leads to is scheduled for`
                : where.draft
                  ? 'Not exported while the page it leads to is a draft'
                  : redirectTargetKey(waiting.get(r.from)!) === RSS_HREF
                    ? 'Not exported until the website has its feed (a public URL and a published post in its feed)'
                    : `Not exported until a post is published in ${waiting.get(r.from)}`}
            </div>
          )}
          <div className="so-redirect-meta">
            {r.custom ? 'Added by you' : 'Recorded when it moved'}
            {/* Temporary is the exception, so it is the one marked: in words, never in colour alone. */}
            {r.temporary || throughTemporary ? <span className="sr-only">,</span> : ', '}
            {r.temporary || throughTemporary ? ' ' : ''}
            {r.temporary || throughTemporary ? <span className="badge">Temporary (302)</span> : 'permanent (301)'}
            {throughTemporary ? ' through a temporary one' : ''}
          </div>
          {heir && <div className="so-redirect-meta">Draft “{heir.title}” takes it over once published</div>}
        </div>
        {!isEditing && (
          <div className="so-redirect-buttons">
            <button
              type="button"
              className="btn btn-sm so-redirect-edit"
              aria-label={`Edit the redirect from ${r.from}`}
              disabled={locked}
              onClick={() => open(r)}
            >
              Edit
            </button>
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              aria-label={`Remove the redirect from ${r.from}`}
              disabled={locked}
              onClick={() => void remove(r.from)}
            >
              Remove
            </button>
          </div>
        )}
        {/* A problem leads with its glyph, in its tone: never the row's ring alone. It reads across the whole row,
                    under the buttons and after them in focus order, as it is seen; while the form says the same thing at
                    its field, it is said there only. */}
        {leads.length > 0 && (
          <div className="so-redirect-problems">
            {leads.map((d, i) => {
              const kind =
                d.code === 'REDIRECT_LOOP'
                  ? 'loop'
                  : d.code === 'REDIRECT_PATH_MISSING'
                    ? 'missing'
                    : d.code === 'REDIRECT_CHAIN'
                      ? 'chain'
                      : '';
              const lead = problemLead(
                state,
                r,
                d,
                kind ? resolvedProblems.get(`${kind}:${r.from}`) : undefined,
                isEditing || locked
                  ? undefined
                  : (to, temporary) => (
                      <button
                        type="button"
                        className="link-btn so-redirect-fix"
                        aria-label={`Send ${r.from} straight to ${to}`}
                        onClick={() => void sendDirect(r, to, temporary)}
                      >
                        Send it there directly
                      </button>
                    )
              );
              const isError = d.severity === 'error';
              return (
                <div key={i} className={`so-redirect-problem is-${isError ? 'error' : 'warning'}`}>
                  {isError ? <CircleAlert aria-hidden="true" /> : <TriangleAlert aria-hidden="true" />}
                  <span>
                    <span className="sr-only">{isError ? 'Problem: ' : 'Warning: '}</span>
                    {lead ?? d.message}
                  </span>
                </div>
              );
            })}
          </div>
        )}
        {isEditing && form}
      </div>
    );
  };
  return (
    <div ref={root} className="so-redirects-fields">
      {/* How many there are, what needs attention, and the way to add or find one, above the list, kept in view as it scrolls. */}
      <div className="so-redirects-bar">
        <div className="so-redirects-head">
          <div className="so-redirects-summary">
            <span className="so-redirects-count">{list.length ? shownText : 'No redirects yet'}</span>
            {errorRows > 0 && (
              <span className="so-redirects-tally is-error">
                <CircleAlert aria-hidden="true" />
                {count(errorRows, 'problem')}
              </span>
            )}
            {warningRows > 0 && (
              <span className="so-redirects-tally is-warning">
                <TriangleAlert aria-hidden="true" />
                {count(warningRows, 'warning')}
              </span>
            )}
          </div>
          <div className="so-redirects-actions">
            <button
              type="button"
              id="site-redirects-test"
              className="btn btn-sm btn-ghost"
              aria-expanded={testing}
              onClick={() => setTesting((t) => !t)}
            >
              Test an address
            </button>
            <button type="button" id="site-redirects-import" className="btn btn-sm" disabled={locked} onClick={() => setImporting(true)}>
              Import redirects
            </button>
            {draft?.from !== null && (
              <button type="button" id="site-redirects-add" className="btn btn-sm" disabled={locked} onClick={() => open(null)}>
                {/* A new redirect left half typed (another form opened) is picked up where it was. */}
                {kept.current.has(NEW) ? 'Resume new redirect' : 'Add redirect'}
              </button>
            )}
          </div>
        </div>
        {(finds || filters) && (
          <div className="so-redirect-find">
            {finds && (
              <div className={`search so-redirect-search${query ? ' has-query' : ''}`}>
                <Search aria-hidden="true" />
                <input
                  ref={findRef}
                  className="input"
                  type="search"
                  aria-label="Find a redirect"
                  placeholder="Find an old address or where it goes"
                  value={query}
                  spellCheck={false}
                  onChange={(e) => narrow({ query: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape' && query) {
                      e.preventDefault();
                      e.stopPropagation();
                      narrow({ query: '' });
                    }
                  }}
                />
                {query && (
                  <button
                    type="button"
                    className="icon-btn sm search-clear"
                    aria-label="Clear the search"
                    // Only the words go: a list narrowed to what needs attention stays so (Show all clears both).
                    onClick={() => (narrow({ query: '' }), findRef.current?.focus())}
                  >
                    <X aria-hidden="true" />
                  </button>
                )}
              </div>
            )}
            {filters && (
              <Segmented<'all' | 'flagged'>
                radio
                label="Show"
                value={flaggedOnly ? 'flagged' : 'all'}
                onChange={(v) => narrow({ flaggedOnly: v === 'flagged' })}
                options={[
                  { value: 'all', label: 'All' },
                  {
                    value: 'flagged',
                    label: (
                      <>
                        Needs attention <span className="so-redirects-n">{flagged}</span>
                      </>
                    )
                  }
                ]}
              />
            )}
          </div>
        )}
        <span className="sr-only" role="status">
          {said || (narrowed ? `${shownText} shown.` : '')}
        </span>
        {keptInView && (
          <p className="field-hint so-redirects-held">
            Redirects you just changed stay in view until you change the find box or the filter.
          </p>
        )}
      </div>
      {!list.length && draft?.from !== null && (
        <p className="so-redirects-empty">
          When a page or post already on the website moves, its old address is kept here so links to it keep working. Replacing an older
          site? Add its old addresses with Add redirect, or paste many at once with Import redirects.
        </p>
      )}
      {testing && (
        <RedirectAddressTest
          state={state}
          onClose={() => {
            setTesting(false);
            requestAnimationFrame(() => root.current?.querySelector<HTMLElement>('#site-redirects-test')?.focus());
          }}
        />
      )}
      {importing && (
        <RedirectImportDialog
          state={state}
          revision={revision}
          onClose={() => setImporting(false)}
          onAdded={(froms) => {
            setImporting(false);
            // Added while the list is narrowed, they stay in view, as a redirect added with the form does.
            if (narrowed) setHeld((h) => new Set([...h, ...froms]));
          }}
        />
      )}
      {general.map((d, i) => (
        <div key={i} className={`so-redirect-problem is-${d.severity === 'error' ? 'error' : 'warning'}`}>
          {d.severity === 'error' ? <CircleAlert aria-hidden="true" /> : <TriangleAlert aria-hidden="true" />}
          <span>{d.message}</span>
        </div>
      ))}
      {draft?.from === null && form}
      {narrowed && rows.length === 0 && (
        <div className="so-redirects-none">
          <span>
            {words
              ? `No redirect matches “${query.trim()}”${flaggedOnly ? ' among the ones that need attention' : ''}.`
              : 'Nothing needs attention now.'}
          </span>
          {/* An old address looked for and not found is most likely one to add, or one the filter hides: that first. */}
          {sought && (sought.has || draft?.from !== null) && (
            <>
              <button
                type="button"
                className="link-btn"
                onClick={() => {
                  if (sought.has) {
                    showAll();
                    requestAnimationFrame(() => rowEl(sought.has!.from)?.querySelector<HTMLElement>('.so-redirect-edit')?.focus());
                  } else open(null, sought.path);
                }}
              >
                {sought.has ? `Show the redirect from ${sought.has.from}` : `Add a redirect from ${sought.path}`}
              </button>
            </>
          )}
          <button type="button" className="link-btn" onClick={showAll}>
            Show all
          </button>
        </div>
      )}
      {rows.length > 0 && (
        // Focus in a row keeps it in the page while a long list scrolls.
        <div
          className="so-redirects-window"
          onFocus={(e) => setFocusRow((e.target as HTMLElement).closest<HTMLElement>('[data-row]')?.dataset.row ?? null)}
          // Focus gone from the list lets its row go with the rest.
          onBlur={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setFocusRow(null)}
          onKeyDown={onListKey}
        >
          {rows.length >= WINDOW_FROM ? (
            <WindowedRows
              api={rowsApi}
              scroller={scroller}
              // The first and last rows too, so Tab into the list from the head (Shift+Tab from below it) starts at its
              // first (last) row, never at whichever the view shows.
              keep={[editing, focusRow, askedRow, rows[0].from, rows[rows.length - 1].from]}
              blocks={[
                {
                  key: 'redirects',
                  rows: rows.map((r) => ({ key: r.from, kind: 'redirect' })),
                  props: { className: 'so-redirects', role: 'list', 'aria-label': 'Redirects' }
                }
              ]}
              row={(shape) => rowOf(byFrom.get(shape.key)!)}
            />
          ) : (
            <div className="so-redirects" role="list" aria-label="Redirects">
              {rows.map(rowOf)}
            </div>
          )}
        </div>
      )}
      {/* A Node.js server reads no host's redirect rules: the server answers each old address itself (generator/host-redirects.ts). */}
      {runsOnNode(state.site) ? (
        <p className="so-redirects-node">
          Built as a Node.js server, the website itself answers every redirect it includes, permanent (301) or temporary (302). No host
          rules are needed.
        </p>
      ) : null}
    </div>
  );
}
