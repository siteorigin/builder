/**
 * The site's own pages before and after a change of its theme: the newer release of its theme it is offered (#6335),
 * opened from that offer in Project health, or a switch to another theme (#6763), opened from Site styles' theme picker.
 * One page at a time, side by side in two live frames of the preview server, with the site's real words, pictures and
 * styles, at a desktop's or a phone's width. Main prepares both from one revision of the project
 * (ProjectLifecycle.prepareThemeReleasePages) and changes nothing of it.
 *
 * The change can be made from here once both pages are on screen, exactly as they were prepared: a change to the site,
 * or another release offered, prepares them again first. Making it is the opener's own (`onTake`): Project health's
 * update, or Site styles' switch, each with its receipt and Undo. Both pages are let go of once others are shown or the
 * dialog closes, and a pair prepared after it was no longer wanted is let go of as it arrives.
 */
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { CircleAlert, Columns2, Eye, Monitor, Smartphone } from 'lucide-react';
import type { SavedVersionPageInfo, ThemeReleasePages } from '@shared/api';
import { acceptMessage, newSessionId, postToFrame, viewAfter, type FrameView } from '@shared/bridge';
import { MEASURING_SESSION_PREFIX } from '@shared/measuring-frame';
import { StudioLoads } from '@shared/studio';
import { VIEWPORT_PRESETS, VIEWPORT_PRESET_NAMES } from '@shared/styles';
import type { Op } from '@shared/ops';
import { themeReleaseOperation } from '@shared/theme-release';
import { savedEntryTarget } from '@shared/version-review';
import { packsGeneration } from '@catalogue/index';
import type { ThemeReleaseUpdate } from '@engine/theme-updates';
import { Facts, Modal, Segmented, Spinner } from '../../components/ui';
import { postShown } from '../../lib/posts';
import { activeWorkspace } from '../../lib/workspace';
import { api, getState, useStore } from '../../store';
import { PageOptions } from '../SavedVersionView';

/** How long the pages get to be prepared, and then each to load, before the dialog says they could not be. */
const PREPARE_MS = 15_000;
/** How long an answer that the site has changed waits for the editor to hear of the change, which prepares them again. */
const STALE_MS = 1500;
/** After a new width both pages lay out again, and may move: until it passes, no scroll of one is followed by the other. */
const SETTLE_LAYOUT_MS = 400;
/** The pasteboard beside each page, and above it, where it starts. It runs off the bottom, where the page scrolls on. */
const BOARD_X = 12;
const BOARD_TOP = 12;

type Size = 'desktop' | 'phone';
type SideName = 'before' | 'after';

/** One side's page on the preview server, and its frame's own session. */
interface Side {
  key: string;
  src: string;
  session: string;
}

/** What became of the pages asked for, `of` the request that asked: only the latest request's is shown or acted on. */
type Outcome =
  | { of: string; kind: 'pair'; before: Side; after: Side; title: string }
  | { of: string; kind: 'unreached'; message: string }
  | { of: string; kind: 'problem'; message: string };

/** What a frame said of the page it was given: shown, shown with a part left out, or not shown. */
/** `broken`: what each part of the page that failed said, in the order heard. */
type Loaded = { shown: true; broken: string[] } | { shown: false; problem: string };

/** The page the editor has in front, as the comparison names it: the entry open in the Posts workspace, or the page. */
function pageInFront(): string | null {
  const s = getState();
  const at = activeWorkspace(s);
  if (s.snapshot && (at === 'write' || at === 'preview')) {
    const shown = postShown(s.snapshot.state, at, s.post, s.postPreviewAt, s.contentCollection);
    if (shown.kind === 'post' && shown.ref) return savedEntryTarget(shown.ref.collectionId, shown.ref.entryId);
    if (shown.kind === 'page') return shown.pageId;
  }
  return s.pageId;
}

/** A pair prepared under two keys, held and let go of as one. */
const pairKey = (r: Extract<ThemeReleasePages, { ok: true }>) => `${r.before.key} ${r.after.key}`;
const releasePair = (pair: string) => {
  for (const key of pair.split(' ')) void api.project.releaseComponentPreview(key).catch(() => undefined);
};

/** A change of theme to compare, in the words the dialog says it with. */
export interface ThemeChange {
  /** The update (themeReleaseOperation) or the switch, as it would be made. */
  operation: Op<'theme.refresh'> | Op<'theme.apply'>;
  /** `update` for a newer release of the site's theme, `switch` for another theme. */
  kind: 'update' | 'switch';
  title: string;
  subtitle: string;
  /** Each side's heading: what it is (Before, Now) and the theme it shows, with its version for an update. */
  before: { label: string; theme: string };
  after: { label: string; theme: string };
  /** The primary button: `Update to Foundation 1.2`, `Switch to Atelier`. */
  action: string;
  /** The button that closes without changing anything. */
  dismiss: string;
  /** Said under the pages once both are on screen. */
  ready: string;
  /** Said as the change is being made. */
  taking: string;
}

/** The newer release Project health offers, as the dialog says it (#6335). */
export function releaseChange(offer: ThemeReleaseUpdate): ThemeChange {
  const what = `${offer.name} ${offer.version}`;
  return {
    operation: themeReleaseOperation(offer),
    kind: 'update',
    title: 'Compare your pages',
    subtitle: `Before and after updating from ${offer.name} ${offer.from} to ${offer.version}`,
    before: { label: 'Before', theme: `${offer.name} ${offer.from}` },
    after: { label: 'After', theme: `${offer.name} ${offer.version}` },
    action: `Update to ${what}`,
    dismiss: 'Close',
    ready: `Your site has not changed yet, and you can undo the update after you make it.${
      offer.styling.motion ? ' Pages are shown at rest here: the theme’s default motion changes too.' : ''
    }`,
    taking: `Updating the site to ${what}…`
  };
}

/** One side's live page, laid out `width` wide and drawn at `scale`. */
function SideFrame({
  side,
  title,
  origin,
  width,
  height,
  scale,
  startY,
  onLoaded,
  onScrolled,
  follow
}: {
  side: Side;
  title: string;
  origin: string;
  width: number;
  height: number;
  scale: number;
  /** Where the page starts, once it has loaded: where the pair before it was scrolled to. */
  startY: () => number;
  onLoaded: (loaded: Loaded) => void;
  /** Where the page is scrolled to, whether it was put there to follow the other, and how far it can scroll. */
  onScrolled: (y: number, followed: boolean, range: number | null) => void;
  /** Given the way to scroll this page as the other is, while it can be. */
  follow: (scroll: ((y: number) => void) | null) => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const told = useRef({ startY, onLoaded, onScrolled, follow });
  told.current = { startY, onLoaded, onScrolled, follow };
  const { key, session } = side;
  useEffect(() => {
    let view: FrameView | null = null;
    let live = false;
    let broken: string[] = [];
    const failed = (problem: string) => {
      // Nothing heard from it later brings it back.
      live = false;
      told.current.onLoaded({ shown: false, problem });
    };
    // A page whose script failed before the bridge started never says it is ready: said, never left loading.
    const deadline = setTimeout(() => failed('The page did not load.'), PREPARE_MS);
    const onMsg = (e: MessageEvent) => {
      const m = acceptMessage(e, frame.current, origin, session, view);
      if (!m) return;
      if (m.type === 'rects' && live) {
        view = viewAfter(m, view);
        const at = (m.payload as { viewport?: { scrollY?: unknown; followed?: unknown; height?: unknown; docHeight?: unknown } }).viewport;
        const range =
          typeof at?.docHeight === 'number' && typeof at.height === 'number' && Number.isFinite(at.docHeight - at.height)
            ? Math.max(0, at.docHeight - at.height)
            : null;
        if (typeof at?.scrollY === 'number' && Number.isFinite(at.scrollY))
          told.current.onScrolled(at.scrollY, at.followed === true, range);
        return;
      }
      if (m.type === 'runtimeError' && live) {
        // A part that broke once the page was up: the page no longer shows all it should.
        const said = (m.payload as { message?: unknown }).message;
        broken = [...new Set([...broken, typeof said === 'string' && said ? said : 'Something went wrong.'])];
        return told.current.onLoaded({ shown: true, broken });
      }
      if (m.type !== 'ready') return;
      // Only the page prepared for this frame speaks for it.
      const p = (m.payload as { preview?: { key?: unknown; mounted?: unknown; noted?: unknown; error?: unknown } }).preview;
      if (!p || p.key !== key) return;
      view = viewAfter(m, view);
      clearTimeout(deadline);
      const error = typeof p.error === 'string' ? p.error : null;
      // A part that threw is left out, the rest of the page around it: shown, and said.
      if (p.mounted !== true && p.noted !== true)
        return failed(error ? `The page could not be shown: ${error}` : 'The page could not be shown.');
      // Shown as visitors see it, with nothing of the editor's on it.
      postToFrame(frame.current, origin, session, 'mode', { mode: 'preview' }, view);
      live = true;
      const y = told.current.startY();
      if (y > 0) postToFrame(frame.current, origin, session, 'syncScroll', { y }, view);
      told.current.follow((to) => postToFrame(frame.current, origin, session, 'syncScroll', { y: to }, view));
      broken = p.mounted === true ? [] : [error ?? 'Something went wrong.'];
      told.current.onLoaded({ shown: true, broken });
    };
    window.addEventListener('message', onMsg);
    const off = api.on('preview:load-failed', (f) => f && f.frame === session && failed('The page did not load.'));
    return () => {
      clearTimeout(deadline);
      window.removeEventListener('message', onMsg);
      off();
      told.current.follow(null);
    };
  }, [origin, session, key]);
  return (
    <iframe
      ref={frame}
      name={session}
      title={title}
      src={side.src}
      sandbox="allow-scripts allow-same-origin"
      style={{ width, height: Math.max(1, Math.round(height / scale)), transform: `scale(${scale})` }}
    />
  );
}

/** A theme update's pages before and after it, opened from Project health (#6335). */
export function ThemeReleaseCompare({
  offer,
  onUpdate,
  ...rest
}: {
  offer: ThemeReleaseUpdate;
  /** The project as the offer describes it: the update is taken against it. */
  revision: number;
  workspaceKey: string;
  /** Why the update can't be taken for now, though its pages can be looked at (a file changed in two places). */
  held: string | null;
  /** Whether the update is being taken. */
  busy: boolean;
  onUpdate: () => void;
  onClose: () => void;
}) {
  const change = useMemo(() => releaseChange(offer), [offer]);
  return <ThemeCompare change={change} onTake={onUpdate} {...rest} />;
}

/** The site's pages before and after `change`, side by side, with the change a button away. */
export function ThemeCompare({
  change,
  revision,
  workspaceKey,
  held,
  refused = null,
  brokenPages,
  onBrokenPages,
  busy,
  onTake,
  onClose
}: {
  change: ThemeChange;
  /** The project as the change was offered for: it is made against it. */
  revision: number;
  workspaceKey: string;
  /** Why the change can't be made for now, though its pages can be looked at. */
  held: string | null;
  /** Why the change, asked for from here, was not made: said here, where it was asked for. */
  refused?: string | null;
  /** The pages found to break with the change (ID to title), kept by the opener so they outlast the dialog. */
  brokenPages?: Record<string, string>;
  onBrokenPages?: (update: (was: Record<string, string>) => Record<string, string>) => void;
  /** Whether the change is being made. */
  busy: boolean;
  onTake: () => void;
  onClose: () => void;
}) {
  const runtime = useStore((s) => s.runtime);
  const url = runtime.state === 'ready' ? runtime.url : null;
  const noun = change.kind;
  const loads = useMemo(() => new StudioLoads(releasePair), []);
  useEffect(() => () => loads.end(), [loads]);

  /** The page asked for: the one the editor has in front, until another is chosen. */
  const [asked, setAsked] = useState<string | null>(pageInFront);
  const [size, setSize] = useState<Size>(() => ((getState().viewport || Infinity) < VIEWPORT_PRESETS.tablet ? 'phone' : 'desktop'));
  const [pages, setPages] = useState<SavedVersionPageInfo[] | null>(null);
  const [pageId, setPageId] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [loaded, setLoaded] = useState<Partial<Record<SideName, Loaded>>>({});
  /** Asked again after a failure: the same page, prepared afresh. */
  const [tries, setTries] = useState(0);

  // All that the pages are prepared from. Pages of anything else are out of date from the moment this changes.
  const operation = JSON.stringify(change.operation);
  const packs = useStore((s) => s.packs);
  const themes = useMemo(() => (packs ? packsGeneration() : 0), [packs]);
  const wanted = JSON.stringify([workspaceKey, revision, operation, themes, url, asked, tries]);
  const current = outcome?.of === wanted ? outcome : null;

  // Where both pages are scrolled to, kept as the same page is prepared again.
  const scroll = useRef({
    y: 0,
    page: null as string | null,
    settling: 0,
    last: { before: 0, after: 0 },
    range: { before: null, after: null } as Record<SideName, number | null>
  });
  const followers = useRef<Record<SideName, ((y: number) => void) | null>>({ before: null, after: null });
  const scrolled = (side: SideName, y: number, followed: boolean, range: number | null) => {
    const s = scroll.current;
    const was = s.last[side];
    s.last[side] = y;
    s.range[side] = range;
    // Where a page was put to follow the other is no scroll of its own, nor is one as both lay out again.
    if (followed || Math.abs(y - was) < 1 || performance.now() < s.settling) return;
    s.y = y;
    follow(side, y);
  };
  /** The other page put as far through itself as `side`'s is at `y`: a theme that makes a page taller or shorter keeps
   * the same part of both in view, where the same distance down would drift apart. */
  const follow = (side: SideName, y: number) => {
    const s = scroll.current;
    const other: SideName = side === 'before' ? 'after' : 'before';
    const from = s.range[side];
    const to = s.range[other];
    followers.current[other]?.(from && to ? Math.round((y / from) * to) : y);
  };

  useEffect(() => {
    // The pages shown go before the next are asked for, so neither frame shows anything but what is named above it.
    loads.end();
    setLoaded({});
    if (!url) return;
    const request = loads.begin();
    let settled = false;
    let grace: ReturnType<typeof setTimeout> | undefined;
    const settle = (next: Outcome) => {
      settled = true;
      setOutcome(next);
    };
    const problem = (message: string) => settle({ of: wanted, kind: 'problem', message });
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const ask = () => {
      timeout = setTimeout(() => loads.latest(request) && problem('The pages took too long to prepare.'), PREPARE_MS);
      void api.project
        .prepareThemeReleasePages({ operation: JSON.parse(operation), revision, pageId: asked }, workspaceKey)
        .then((r) => {
          clearTimeout(timeout);
          if (r?.ok === true) {
            // Prepared after the dialog gave up on them, or moved on to others: let go of at once.
            if (settled) return releasePair(pairKey(r));
            if (!loads.prepared(request, pairKey(r))) return;
            setPages(r.pages);
            setPageId(r.pageId);
            const s = scroll.current;
            scroll.current = {
              ...s,
              y: s.page === r.pageId ? s.y : 0,
              page: r.pageId,
              last: { before: 0, after: 0 },
              range: { before: null, after: null }
            };
            const side = (made: { key: string; path: string }): Side => ({
              key: made.key,
              src: url + made.path,
              session: MEASURING_SESSION_PREFIX + newSessionId()
            });
            const title = r.pages.find((p) => p.id === r.pageId)?.title ?? 'Page';
            return settle({ of: wanted, kind: 'pair', before: side(r.before), after: side(r.after), title });
          }
          if (settled || !loads.latest(request)) return;
          if (!r) return problem('The pages could not be prepared.');
          // The other pages stay to choose from when only this one couldn't be shown.
          if (r.pages) setPages(r.pages);
          if (r.pageId) setPageId(r.pageId);
          if (r.reason === 'unreached') return settle({ of: wanted, kind: 'unreached', message: r.message });
          if (r.reason === 'failed') return problem(r.message);
          // The editor hears of the change that made it stale in a moment, and these are prepared again for it.
          grace = setTimeout(() => problem(r.message), STALE_MS);
        })
        .catch((e: unknown) => {
          clearTimeout(timeout);
          if (settled || !loads.latest(request)) return;
          problem(`The pages could not be prepared: ${e instanceof Error ? e.message : String(e)}`);
        });
    };
    // A run of changes to the site is one more pair, once it pauses.
    const start = setTimeout(ask, loads.settle(performance.now(), false));
    return () => {
      clearTimeout(start);
      clearTimeout(timeout);
      clearTimeout(grace);
      loads.supersede();
    };
    // `wanted` is everything the request is made of.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted, loads]);

  // Each page is laid out at the size's width and drawn to fit its half; both halves are the same size, the smaller of
  // the two boards, so a note under one of them never hides the end of its page.
  const boards = useRef<Partial<Record<SideName, HTMLDivElement | null>>>({});
  const [room, setRoom] = useState<{ w: number; h: number } | null>(null);
  useEffect(() => {
    const els = [boards.current.before, boards.current.after].filter((el): el is HTMLDivElement => !!el);
    if (!els.length) return;
    const measure = () => {
      const w = Math.min(...els.map((el) => el.clientWidth)) - 2 * BOARD_X;
      const h = Math.min(...els.map((el) => el.clientHeight)) - BOARD_TOP;
      if (w > 0 && h > 0) setRoom((was) => (was && was.w === w && was.h === h ? was : { w, h }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    for (const el of els) ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const width = VIEWPORT_PRESETS[size];
  const scale = room ? Math.min(1, room.w / width) : 1;

  const stopped = runtime.state === 'error' || runtime.state === 'unavailable';
  const waiting = url
    ? null
    : stopped
      ? `The pages can’t be compared while the preview isn’t running: ${runtime.message}`
      : runtime.state === 'starting' || runtime.state === 'preparing'
        ? 'Waiting for the preview to start…'
        : 'The pages can be compared once the preview is running.';
  const pair = !waiting && current?.kind === 'pair' ? current : null;
  const sideProblem = (side: SideName) => {
    const l = pair && loaded[side];
    return l && !l.shown ? l.problem : null;
  };
  const problem =
    (stopped ? waiting : null) ?? (current?.kind === 'problem' ? current.message : (sideProblem('before') ?? sideProblem('after')));
  const bothShown = !!pair && !!loaded.before?.shown && !!loaded.after?.shown;
  const unreached = !waiting && current?.kind === 'unreached' ? current.message : null;
  // Only what has been looked at is taken: both pages on screen, made from the site and the release as they are now.
  // Nor one that breaks a part of the page that works now.
  const brokenOn = (side: SideName) => (loaded[side]?.shown ? loaded[side].broken : []);
  const broken = bothShown && brokenOn('after').some((said) => !brokenOn('before').includes(said));
  // Pages found to break with a switch, kept by the opener for the same switch of the same site (`brokenPages`): another
  // page that works doesn't make the switch safe again, here or from the picker. A page shown working again is taken off.
  const knownBroken = brokenPages ?? {};
  // Kept by page and width: a page that breaks on a phone is checked on a phone again.
  const shownId = bothShown && pageId ? `${pageId} ${size}` : null;
  const shownTitle = bothShown && pair ? `“${pair.title}” on a ${size === 'phone' ? 'phone' : 'desktop'}` : undefined;
  useEffect(() => {
    if (!shownId || !onBrokenPages) return;
    onBrokenPages((was) => {
      if (broken && shownTitle) return was[shownId] === shownTitle ? was : { ...was, [shownId]: shownTitle };
      if (!(shownId in was)) return was;
      const { [shownId]: _fixed, ...rest } = was;
      return rest;
    });
  }, [shownId, shownTitle, broken, onBrokenPages]);
  const brokenElsewhere = Object.entries(knownBroken)
    .filter(([id]) => id !== shownId)
    .map(([, said]) => said);
  // A switch is made only from both pages on screen; an update that reaches no page can be made without them.
  const comparable = !problem && (bothShown || (!!unreached && change.kind === 'update'));
  const takeable = comparable && !broken && !brokenElsewhere.length && !held && !busy;
  const noteId = useId();
  const switching = change.kind === 'switch';
  const note = busy
    ? change.taking
    : problem
      ? stopped
        ? `Your site has not changed. The pages can be compared once the preview is running again.`
        : switching
          ? `Your site is still on ${change.before.theme}. Try again or choose another page.`
          : 'Your site has not changed. Try again or choose another page, or close this to update without comparing.'
      : unreached && switching
        ? `There are no pages to compare. Your site is still on ${change.before.theme}.`
        : !comparable
          ? (waiting ?? `Preparing the page before and after the ${noun}…`)
          : (held ??
            (broken
              ? switching
                ? `Part of this page doesn’t work in ${change.after.theme}. Choose another page to check it, or keep ${change.before.theme}.`
                : 'Part of this page doesn’t work after the update. Choose another page, or close this to update anyway.'
              : brokenElsewhere.length && switching
                ? `Part of ${brokenElsewhere.join(' and ')} doesn’t work in ${change.after.theme}, so the switch is held. Keep ${change.before.theme}, or check that page again.`
                : change.ready));

  const half = (side: SideName) => {
    const { label, theme } = change[side];
    const at = pair?.[side];
    const l = pair ? loaded[side] : undefined;
    return (
      <section className="release-compare-side" aria-label={`${label}, ${theme}`} data-side={side}>
        <h3>
          <Facts>
            {label}
            <span className="muted">{theme}</span>
          </Facts>
        </h3>
        <div className="release-compare-board" ref={(el) => void (boards.current[side] = el)}>
          {pair && at && room && url && (
            <div
              className="release-compare-sheet"
              style={{ width: Math.round(width * scale), height: room.h, visibility: bothShown && !problem ? undefined : 'hidden' }}
            >
              <SideFrame
                key={at.session}
                side={at}
                title={`“${pair.title}” ${side} the ${noun}, in ${theme}, ${width} px wide`}
                origin={new URL(url).origin}
                width={width}
                height={room.h}
                scale={scale}
                startY={() => scroll.current.y}
                onLoaded={(now) => setLoaded((was) => ({ ...was, [side]: now }))}
                onScrolled={(y, followed, range) => scrolled(side, y, followed, range)}
                follow={(to) => void (followers.current[side] = to)}
              />
            </div>
          )}
        </div>
        {bothShown && !problem && l?.shown && l.broken.length > 0 && (
          <p className="release-compare-partial" role="status">
            <CircleAlert aria-hidden="true" /> Something on this page couldn’t be shown or run: {l.broken.at(-1)}
          </p>
        )}
      </section>
    );
  };

  return (
    <Modal
      title={change.title}
      subtitle={change.subtitle}
      icon={change.kind === 'switch' ? <Eye /> : <Columns2 />}
      onClose={onClose}
      busy={busy}
      wide
      footer={
        <>
          <p className="release-compare-note grow" id={noteId} role="status">
            {note}
          </p>
          <button className="btn" onClick={onClose} disabled={busy}>
            {change.dismiss}
          </button>
          {/* Held, not disabled: focus stays on it as the pages are prepared again. */}
          <button
            className={`btn btn-primary${busy ? ' running' : ''}`}
            aria-disabled={!takeable || undefined}
            aria-describedby={noteId}
            data-theme-compare-take=""
            onClick={() => takeable && onTake()}
          >
            {busy && <Spinner decorative />}
            {change.action}
          </button>
        </>
      }
    >
      <div className="release-compare" data-state={problem ? 'problem' : bothShown ? 'ready' : unreached ? 'unreached' : 'loading'}>
        <div className="release-compare-bar">
          <label className="release-compare-page">
            <span>Page</span>
            <select
              className="select"
              value={pageId ?? ''}
              disabled={!pages?.length || busy}
              onChange={(e) => {
                setPageId(e.target.value);
                setAsked(e.target.value);
              }}
            >
              {!pages?.length && <option value="">{unreached ? 'No pages to compare' : 'Loading pages…'}</option>}
              {pages && <PageOptions pages={pages} />}
            </select>
          </label>
          {!!pages?.length && (
            <span className="muted release-compare-count">
              {pages.length === 1 ? 'One page to compare' : `${pages.length} pages to compare`}
            </span>
          )}
          <span className="grow" />
          <Segmented<Size>
            solid
            label="Page width"
            value={size}
            options={[
              { value: 'desktop', label: VIEWPORT_PRESET_NAMES.desktop, icon: <Monitor /> },
              { value: 'phone', label: VIEWPORT_PRESET_NAMES.phone, icon: <Smartphone /> }
            ]}
            onChange={(next) => {
              scroll.current.settling = performance.now() + SETTLE_LAYOUT_MS;
              // Once both have laid out at the new width, the after page is put level with the before page again.
              setTimeout(() => follow('before', scroll.current.last.before), SETTLE_LAYOUT_MS + 50);
              setSize(next);
            }}
          />
        </div>
        {/* Said apart from the pages' own status, which goes on saying what is shown now. */}
        {refused && !busy && (
          <p className="field-error release-compare-refused" role="alert">
            {refused} Your site is still on {change.before.theme}.
          </p>
        )}
        <div className="release-compare-sides">
          {half('before')}
          {half('after')}
          {problem ? (
            <div className="release-compare-state" role="alert">
              <p>
                <CircleAlert aria-hidden="true" /> {problem}
              </p>
              {!waiting && (
                <button className="btn btn-sm" onClick={() => setTries((n) => n + 1)}>
                  Try again
                </button>
              )}
            </div>
          ) : (
            !bothShown && (
              // What is under way is said in the footer, once.
              <p className="release-compare-state" aria-hidden={!unreached || undefined}>
                {!unreached && <Spinner decorative />} {unreached ?? waiting ?? 'Preparing your page…'}
              </p>
            )
          )}
        </div>
      </div>
    </Modal>
  );
}
