/**
 * A saved version's pages as they were saved (#4062), shown in History's Saved versions without restoring anything: a
 * page of the version, chosen from its pages, rendered live by the preview server from the version's own documents,
 * stylesheets and media (@shared/component-preview), at the canvas's width or another screen size chosen here (#6986),
 * and scaled to fit. Neither the project nor the canvas's own width ever changes, and edits made meanwhile never change what it shows. Its links lead nowhere and its forms send nothing:
 * other pages, and the entries it has a page for (#5897), are chosen from the list above it.
 *
 * Each page shown is prepared on the preview server running now, and let go of once another is shown, the view closes
 * or its tab is put away; a page prepared after it was no longer wanted is let go of as it arrives.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { ArchiveRestore, Bookmark, CircleAlert, Eye, MoveHorizontal } from 'lucide-react';
import type { SavedVersionInfo, SavedVersionPageInfo } from '@shared/api';
import { StudioLoads } from '@shared/studio';
import { api, useStore } from '../store';
import { VIEWPORT_PRESETS, VIEWPORT_PRESET_NAMES, presetForWidth, type ViewportPreset } from '@shared/styles';
import { PRESET_GLYPHS } from '../components/preset-glyphs';
import { Facts, Segmented, Spinner } from '../components/ui';
import { Tooltip } from '../components/Tooltip';
import { acceptMessage, newSessionId, postToFrame, viewAfter, type FrameView } from '@shared/bridge';
import { MEASURING_SESSION_PREFIX } from '@shared/measuring-frame';
import { savedAt } from '../lib/versions';
import { fullWhen, lowerDay } from '../lib/when';

/** How long a page gets to be prepared, and then to load, before the view says it could not be. */
const PREPARE_MS = 15_000;
/** The width the page is laid out at when the canvas has none yet. */
const DEFAULT_WIDTH = 1280;
/** The pasteboard around the page (#5730): room beside it, and above it, where it starts. It runs off the bottom. */
const BOARD_X = 24;
/** What “As saved” means, in its tooltip and read with the heading. */
const AS_SAVED =
  'These are this version’s pages as it saved them, not as they are now. Looking at them changes nothing, and their links and forms do nothing here: choose another page from the list.';
const BOARD_TOP = 16;

/**
 * Which of History's two widths a saved version is shown in (#5730), by the canvas's width: the same for its pages and
 * its review, and at every size its pages are looked at (#6986), so the dialog keeps its place throughout. Wide enough for a desktop page at full size where the window allows, and a
 * narrower one for a phone or tablet page, which would otherwise sit in a field of empty pasteboard.
 */
export const versionSpan = (width: number): 'wide' | 'narrow' => (width > 1000 ? 'wide' : 'narrow');

/**
 * A saved version's name, and when it was saved, as both its pages and its review head them (#5730), so the version is
 * recognised at once and stays put between the two. `controls` sit across from the name and `facts` across from when
 * it was saved, so each line of the band pairs what belongs together.
 */
export function VersionHead({
  version,
  twin,
  heading,
  id,
  describedBy,
  badge,
  controls,
  facts
}: {
  version: SavedVersionInfo;
  twin?: { precise: string; place: string };
  heading: RefObject<HTMLHeadingElement | null>;
  /** The step's own prefix: its when line is `{id}-when`. */
  id: string;
  describedBy: string;
  /** A status said first on the when line. */
  badge?: ReactNode;
  controls?: ReactNode;
  facts?: ReactNode;
}) {
  return (
    <div className="version-head">
      <h3 ref={heading} tabIndex={-1} aria-describedby={describedBy}>
        {version.auto ? <ArchiveRestore aria-hidden="true" /> : <Bookmark aria-hidden="true" />}
        <span>{version.name}</span>
      </h3>
      <p className="muted version-review-when">
        {badge}
        <Tooltip label={fullWhen(version.time)}>
          <span id={`${id}-when`}>
            {version.restored ? 'Saved automatically after a restore, ' : version.auto ? 'Saved automatically, ' : 'Saved '}
            {lowerDay(savedAt(version.time))}
            {twin && ` (${twin.precise}, ${twin.place})`}
          </span>
        </Tooltip>
      </p>
      {controls && <div className="version-head-controls">{controls}</div>}
      {facts && <div className="version-head-facts">{facts}</div>}
    </div>
  );
}

/**
 * A saved version's pages to choose from, then its entries (#5897), each collection's under its name as the version
 * has it, so a post is found where the site keeps it.
 */
export function PageOptions({ pages }: { pages: SavedVersionPageInfo[] }) {
  const option = (p: SavedVersionPageInfo) => (
    <option key={p.id} value={p.id}>
      {p.title} ({p.route})
    </option>
  );
  const groups = new Map<string, { name: string; entries: SavedVersionPageInfo[] }>();
  for (const p of pages) {
    if (!p.collection) continue;
    const group = groups.get(p.collection.id) ?? { name: p.collection.name, entries: [] };
    group.entries.push(p);
    groups.set(p.collection.id, group);
  }
  return (
    <>
      {pages.filter((p) => !p.collection).map(option)}
      {[...groups].map(([id, g]) => (
        <optgroup key={id} label={g.name}>
          {g.entries.map(option)}
        </optgroup>
      ))}
    </>
  );
}

/** What the frame holds: the page prepared (its key and title), its address on the preview server, and the frame's own session. */
interface Shown {
  key: string;
  src: string;
  session: string;
  page: string;
}

export function SavedVersionView({
  version,
  twin,
  active,
  heading,
  note,
  page: startPage = null,
  onPage,
  size,
  onSize
}: {
  version: SavedVersionInfo;
  /** For a version sharing its name with another: the second it was saved and its place among them. */
  twin?: { precise: string; place: string };
  /** Whether its History tab is the one shown: a page is prepared only then. */
  active: boolean;
  heading: RefObject<HTMLHeadingElement | null>;
  /** History's notes on what is held up and what failed, under when it was saved. */
  note?: ReactNode;
  /** The page to open on, chosen earlier in this visit (back from its review): null for the version's Home. */
  page?: string | null;
  /** Told of each page chosen, so a visit to its review and back comes back to it. */
  onPage?: (id: string) => void;
  /** The screen size chosen to look at the pages at (#6986): null for the canvas's own width. */
  size: ViewportPreset | null;
  onSize: (size: ViewportPreset | null) => void;
}) {
  const runtime = useStore((s) => s.runtime);
  const workspaceKey = useStore((s) => s.snapshot?.workspaceKey);
  const canvasWidth = useStore((s) => s.viewport) || DEFAULT_WIDTH;
  // Only the frame is resized at another size: the page in it stays, and answers its own breakpoints.
  const width = size ? VIEWPORT_PRESETS[size] : canvasWidth;
  const url = runtime.state === 'ready' ? runtime.url : null;
  const loads = useMemo(() => new StudioLoads((key) => void api.project.releaseComponentPreview(key).catch(() => undefined)), []);
  useEffect(() => () => loads.end(), [loads]);
  /** The page asked for: null for the one the version opens on (its Home). */
  const [asked, setAsked] = useState<string | null>(startPage);
  const [pages, setPages] = useState<SavedVersionPageInfo[] | null>(null);
  /** The page in the frame (or being put there): its ID. */
  const [pageId, setPageId] = useState<string | null>(null);
  const [shown, setShown] = useState<Shown | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  /** A part of the page shown that could not be shown as saved: the rest is, that part showing its note. */
  const [partial, setPartial] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  /** Asked again after a failure: the same page, prepared afresh. */
  const [tries, setTries] = useState(0);

  useEffect(() => {
    // The page shown goes before the next is asked for, its frame first and then its files: the frame never shows
    // another page than the one named, nor waits behind it, and nothing of it is held while the next is prepared.
    loads.end();
    setShown(null);
    setReady(false);
    setProblem(null);
    setPartial(null);
    // Nothing to prepare on (or nobody to see it): prepared again once there is.
    if (!active || !url || !workspaceKey) return;
    const request = loads.begin();
    let settled = false;
    const timeout = setTimeout(() => {
      if (settled || !loads.latest(request)) return;
      settled = true;
      setProblem('The page took too long to prepare.');
    }, PREPARE_MS);
    void api.project
      .prepareSavedVersionPage(version.id, asked, workspaceKey)
      .then((r) => {
        clearTimeout(timeout);
        if (r?.ok === true) {
          // Prepared after a later request, or after the view gave up on it: let go of at once.
          if (settled) return void api.project.releaseComponentPreview(r.key).catch(() => undefined);
          settled = true;
          if (!loads.prepared(request, r.key)) return;
          setPages(r.pages);
          setPageId(r.pageId);
          setReady(false);
          const page = r.pages.find((p) => p.id === r.pageId);
          setShown({
            key: r.key,
            src: url + r.path,
            session: MEASURING_SESSION_PREFIX + newSessionId(),
            page: page?.title ?? 'Page'
          });
          return;
        }
        if (settled || !loads.latest(request)) return;
        settled = true;
        // The version's other pages stay to choose from when only this one couldn't be shown.
        if (r && r.ok === false && r.pages) {
          setPages(r.pages);
          if (r.pageId) setPageId(r.pageId);
        }
        setProblem(r && r.ok === false ? r.message : 'The page could not be prepared.');
      })
      .catch((e: unknown) => {
        clearTimeout(timeout);
        if (settled || !loads.latest(request)) return;
        settled = true;
        setProblem(`The page could not be prepared: ${e instanceof Error ? e.message : String(e)}`);
      });
    return () => {
      clearTimeout(timeout);
      // One on its way is out of date, and let go of as it arrives; the page shown stays until the next replaces it.
      loads.supersede();
    };
    // The version's name only titles the frame: a rename prepares nothing again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, url, workspaceKey, version.id, asked, tries, loads]);

  // Laid out at its width on a pasteboard, as the canvas shows a page: centred, scaled down only to fit the
  // room beside it, and running off the bottom, where the page scrolls on.
  const box = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState<{ w: number; h: number } | null>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    // A moment with no size (laid out again, or its tab hidden) keeps the last room: the frame stays, and its page with it.
    const measure = () => {
      const w = el.clientWidth - 2 * BOARD_X;
      const h = el.clientHeight - BOARD_TOP;
      if (w > 0 && h > 0) setRoom({ w, h });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // A room not laid out yet (its tab hidden) has no size to fit the page to: the frame waits for one.
  const fits = !!room;
  const scale = fits ? Math.min(1, room.w / width) : 1;
  // The page's size as it is on screen.
  const shownWidth = Math.round(width * scale);
  const preset = presetForWidth(width);

  const starting = runtime.state === 'starting' || runtime.state === 'preparing';
  const stopped = runtime.state === 'error' || runtime.state === 'unavailable';
  const waiting = starting
    ? 'Waiting for the preview to start…'
    : stopped
      ? `The saved version can’t be shown while the preview isn’t running: ${runtime.message}`
      : !url
        ? 'The saved version can be shown once the preview is running.'
        : null;
  // The frame is on the view: the page has its room, and a preview to load from.
  const framed = !!shown && !waiting && fits;

  const frame = useRef<HTMLIFrameElement>(null);
  const origin = url ? new URL(url).origin : null;
  const session = shown?.session ?? null;
  const shownKey = shown?.key ?? null;
  useEffect(() => {
    if (!session || !framed) return;
    let view: FrameView | null = null;
    // A page whose script failed before the bridge started never says it is ready: said, never left spinning. Timed
    // from when its frame is on the view, never while it waits for room.
    const deadline = setTimeout(() => setProblem((was) => was ?? 'The page did not load.'), PREPARE_MS);
    const onMsg = (e: MessageEvent) => {
      const m = acceptMessage(e, frame.current, origin, session, view);
      if (!m) return;
      view = viewAfter(m, view);
      if (m.type !== 'ready') return;
      // Only the page prepared for this frame speaks for it: anything else it came to show is not the saved page.
      const p = m.payload as { preview?: { key?: unknown; mounted?: unknown; noted?: unknown; error?: unknown } };
      if (!p.preview || p.preview.key !== shownKey || !loads.shows(shownKey)) return;
      // Shown as visitors see it, with nothing of the editor's on it.
      postToFrame(frame.current, origin, session, 'mode', { mode: 'preview' }, view);
      const error = typeof p.preview.error === 'string' ? p.preview.error : null;
      if (p.preview.mounted !== true) {
        // A part that threw is left out (its note is the editor's, hidden as visitors see the page), the rest of the
        // page as saved around it: shown, and said.
        if (p.preview.noted === true) setPartial(error ?? 'Something went wrong.');
        else setProblem(error ? `The page could not be shown: ${error}` : 'The page could not be shown.');
      }
      clearTimeout(deadline);
      setReady(true);
    };
    window.addEventListener('message', onMsg);
    const off = api.on('preview:load-failed', (f) => f && f.frame === session && setProblem('The page did not load.'));
    return () => {
      clearTimeout(deadline);
      window.removeEventListener('message', onMsg);
      off();
    };
  }, [session, framed, shownKey, origin, loads]);

  // What went wrong is said at once; what is still to come is a status.
  const alert = problem ?? (stopped ? waiting : null);
  const showing = !!shown && ready && !waiting && !problem;
  const page = pages?.find((p) => p.id === pageId);
  // The width the page is laid out at, named as the canvas's sizes name it, and how far it is scaled down to fit.
  const widthSaid = `${preset ? `${VIEWPORT_PRESET_NAMES[preset]}, ` : ''}${width} px wide${scale < 1 ? `, shown at ${Math.round(scale * 100)}%` : ''}`;
  return (
    <div className="history-scroll version-review version-view" data-testid="version-view" data-span={versionSpan(canvasWidth)}>
      <VersionHead
        version={version}
        twin={twin}
        heading={heading}
        id="version-view"
        describedBy="version-view-when version-view-note"
        badge={
          // What is shown is not the site as it is: said first, as a status, with the reason it changes nothing.
          <Tooltip label={AS_SAVED}>
            <span className="badge version-view-badge">
              <Eye aria-hidden="true" /> As saved
              <span id="version-view-note" className="sr-only">
                {AS_SAVED}
              </span>
            </span>
          </Tooltip>
        }
        controls={
          <>
            <label className="version-view-page">
              <span>Page</span>
              <select
                className="select"
                value={pageId ?? ''}
                disabled={!pages?.length}
                onChange={(e) => {
                  setPageId(e.target.value);
                  setAsked(e.target.value);
                  onPage?.(e.target.value);
                }}
              >
                {!pages && <option value="">Loading pages…</option>}
                {pages && <PageOptions pages={pages} />}
              </select>
            </label>
            <Segmented<ViewportPreset | 'canvas'>
              radio
              label="Page width"
              value={preset ?? 'canvas'}
              onChange={(next) => onSize(next === 'canvas' ? null : next)}
              options={[
                ...(['wide', 'desktop', 'tablet', 'phone'] as const).map((value) => ({
                  value,
                  icon: PRESET_GLYPHS[value],
                  name: VIEWPORT_PRESET_NAMES[value],
                  tip: `${VIEWPORT_PRESETS[value]} px`
                })),
                // A canvas at a width no preset names keeps a way back to it.
                ...(presetForWidth(canvasWidth)
                  ? []
                  : [{ value: 'canvas' as const, icon: <MoveHorizontal />, name: 'Canvas width', tip: `${canvasWidth} px` }])
              ]}
            />
          </>
        }
        facts={
          <Facts className="muted version-view-facts">
            {page && pages && pages.length > 1 ? `${pages.indexOf(page) + 1} of ${pages.length} pages` : ''}
            {widthSaid}
          </Facts>
        }
      />
      {note}
      {partial && showing && (
        <p className="version-view-partial" role="status">
          <CircleAlert aria-hidden="true" /> Part of this page couldn’t be shown as it was saved, and is left out: {partial}
        </p>
      )}
      <div className="version-view-frame" ref={box} data-state={alert ? 'problem' : showing ? 'ready' : 'loading'}>
        {framed && shown && room && (
          <div
            className="version-view-sheet"
            style={{
              width: shownWidth,
              height: room.h,
              visibility: showing ? undefined : 'hidden'
            }}
          >
            <iframe
              key={shown.session}
              ref={frame}
              name={shown.session}
              title={`“${shown.page}” as saved in “${version.name}”, ${width} px wide`}
              src={shown.src}
              sandbox="allow-scripts allow-same-origin"
              style={{
                width,
                height: Math.max(1, Math.round(room.h / scale)),
                transform: `scale(${scale})`
              }}
            />
          </div>
        )}
        {alert ? (
          <div className="version-view-state" role="alert">
            <p>
              <CircleAlert aria-hidden="true" /> {alert}
            </p>
            {problem && (
              <button className="btn btn-sm" onClick={() => setTries((n) => n + 1)}>
                Try again
              </button>
            )}
          </div>
        ) : (
          !showing && (
            <p className="version-view-state" role="status">
              {(starting || (url && active)) && <Spinner decorative />} {waiting ?? 'Preparing the page as it was saved…'}
            </p>
          )
        )}
      </div>
    </div>
  );
}
