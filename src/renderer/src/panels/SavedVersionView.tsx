/**
 * A saved version's pages as they were saved (#4062), shown in History's Saved versions without restoring anything: a
 * page of the version, chosen from its pages, rendered live by the preview server from the version's own documents,
 * stylesheets and media (@shared/component-preview), at the canvas's width and scaled to fit. The project never
 * changes, and edits made meanwhile never change what it shows. Its links lead nowhere and its forms send nothing:
 * other pages are chosen from the list above it.
 *
 * Each page shown is prepared on the preview server running now, and let go of once another is shown, the view closes
 * or its tab is put away; a page prepared after it was no longer wanted is let go of as it arrives.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { ArchiveRestore, Bookmark, CircleAlert, Eye } from 'lucide-react';
import type { SavedVersionInfo, SavedVersionPageInfo } from '@shared/api';
import { StudioLoads } from '@shared/studio';
import { api, useStore } from '../store';
import { Spinner } from '../components/ui';
import { Tooltip } from '../components/Tooltip';
import { acceptMessage, newSessionId, postToFrame, viewAfter, type FrameView } from '../lib/bridge';
import { MEASURING_SESSION_PREFIX } from '../lib/measuring-frame';
import { savedAt } from '../lib/versions';
import { fullWhen, lowerDay } from '../lib/when';

/** How long a page gets to be prepared, and then to load, before the view says it could not be. */
const PREPARE_MS = 15_000;
/** The width the page is laid out at when the canvas has none yet. */
const DEFAULT_WIDTH = 1280;

/** What the frame holds: the page prepared, its address on the preview server, and the frame's own session. */
interface Shown {
  src: string;
  session: string;
  title: string;
}

export function SavedVersionView({
  version,
  twin,
  active,
  heading,
  note
}: {
  version: SavedVersionInfo;
  /** For a version sharing its name with another: the second it was saved and its place among them. */
  twin?: { precise: string; place: string };
  /** Whether its History tab is the one shown: a page is prepared only then. */
  active: boolean;
  heading: RefObject<HTMLHeadingElement | null>;
  /** History's notes on what is held up and what failed, under when it was saved. */
  note?: ReactNode;
}) {
  const runtime = useStore((s) => s.runtime);
  const workspaceKey = useStore((s) => s.snapshot?.workspaceKey);
  const width = useStore((s) => s.viewport) || DEFAULT_WIDTH;
  const url = runtime.state === 'ready' ? runtime.url : null;
  const loads = useMemo(() => new StudioLoads((key) => void api.project.releaseComponentPreview(key).catch(() => undefined)), []);
  useEffect(() => () => loads.end(), [loads]);
  /** The page asked for: null for the one the version opens on (its Home). */
  const [asked, setAsked] = useState<string | null>(null);
  const [pages, setPages] = useState<SavedVersionPageInfo[] | null>(null);
  /** The page in the frame (or being put there): its ID. */
  const [pageId, setPageId] = useState<string | null>(null);
  const [shown, setShown] = useState<Shown | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!active || !url || !workspaceKey) {
      // Nothing to prepare on (or nobody to see it): what was shown goes, and is prepared again once there is.
      loads.end();
      setShown(null);
      setReady(false);
      setProblem(null);
      return;
    }
    const request = loads.begin();
    let settled = false;
    setProblem(null);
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
            src: url + r.path,
            session: MEASURING_SESSION_PREFIX + newSessionId(),
            title: `“${page?.title ?? 'Page'}” as saved in “${version.name}”`
          });
          return;
        }
        if (settled || !loads.latest(request)) return;
        settled = true;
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
  }, [active, url, workspaceKey, version.id, asked, loads]);

  const frame = useRef<HTMLIFrameElement>(null);
  const origin = url ? new URL(url).origin : null;
  const session = shown?.session ?? null;
  useEffect(() => {
    if (!session) return;
    let view: FrameView | null = null;
    // A page whose script failed before the bridge started never says it is ready: said, never left spinning.
    const deadline = setTimeout(() => setProblem((was) => was ?? 'The page did not load.'), PREPARE_MS);
    const onMsg = (e: MessageEvent) => {
      const m = acceptMessage(e, frame.current, origin, session, view);
      if (!m) return;
      view = viewAfter(m, view);
      if (m.type !== 'ready') return;
      // Shown as visitors see it, with nothing of the editor's on it.
      postToFrame(frame.current, origin, session, 'mode', { mode: 'preview' }, view);
      const p = m.payload as { preview?: { mounted?: unknown; error?: unknown } };
      if (p.preview && p.preview.mounted === false)
        setProblem(
          typeof p.preview.error === 'string' ? `The page could not be shown: ${p.preview.error}` : 'The page could not be shown.'
        );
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
  }, [session, origin]);

  // Laid out at the canvas's width, scaled to the room the view has, and as tall as that room.
  const box = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState<{ w: number; h: number } | null>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => setRoom({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const scale = room ? Math.min(1, room.w / width) : 1;

  const waiting =
    runtime.state === 'starting' || runtime.state === 'preparing'
      ? 'Waiting for the preview to start…'
      : runtime.state === 'error' || runtime.state === 'unavailable'
        ? `The saved version can’t be shown while the preview isn’t running: ${runtime.message}`
        : !url
          ? 'The saved version can be shown once the preview is running.'
          : null;
  const page = pages?.find((p) => p.id === pageId);
  return (
    <div className="history-scroll version-review version-view" data-testid="version-view">
      <h3 ref={heading} tabIndex={-1} aria-describedby="version-view-when">
        {version.auto ? <ArchiveRestore aria-hidden="true" /> : <Bookmark aria-hidden="true" />}
        <span>{version.name}</span>
      </h3>
      <Tooltip label={fullWhen(version.time)}>
        <p id="version-view-when" className="muted version-review-when">
          {version.restored ? 'Saved automatically after a restore, ' : version.auto ? 'Saved automatically, ' : 'Saved '}
          {lowerDay(savedAt(version.time))}
          {twin && ` (${twin.precise}, ${twin.place})`}
        </p>
      </Tooltip>
      {note}
      {/* History's pinned note (HistoryNote), in its neutral face: what is shown is not the site as it is. */}
      <div className="scope-note info history-note version-view-note">
        <Eye aria-hidden="true" />
        <span>This is the site as this version saved it, not as it is now. Looking at it changes nothing.</span>
      </div>
      <div className="version-view-bar">
        <label className="version-view-page">
          <span>Page</span>
          <select
            className="select"
            value={pageId ?? ''}
            disabled={!pages?.length}
            onChange={(e) => {
              // The page shown before is hidden while the one chosen is prepared: the frame never shows another page than the list names.
              setPageId(e.target.value);
              setAsked(e.target.value);
              setReady(false);
            }}
          >
            {!pages && <option value="">Loading pages…</option>}
            {pages?.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title} ({p.route})
              </option>
            ))}
          </select>
        </label>
        {page && pages && pages.length > 1 && (
          <span className="muted version-view-count">
            {pages.indexOf(page) + 1} of {pages.length} pages
          </span>
        )}
      </div>
      <div className="version-view-frame" ref={box} data-state={problem || waiting ? 'problem' : ready && shown ? 'ready' : 'loading'}>
        {shown && !waiting && room && (
          <iframe
            key={shown.session}
            ref={frame}
            name={shown.session}
            title={shown.title}
            src={shown.src}
            sandbox="allow-scripts allow-same-origin"
            style={{
              width,
              height: Math.max(1, Math.round(room.h / scale)),
              transform: `scale(${scale})`,
              visibility: ready && !problem ? undefined : 'hidden'
            }}
          />
        )}
        {problem || (waiting && runtime.state !== 'starting' && runtime.state !== 'preparing') ? (
          <p className="version-view-state" role="alert">
            <CircleAlert aria-hidden="true" /> {problem ?? waiting}
          </p>
        ) : (
          (!shown || !ready || waiting) && (
            <p className="version-view-state">
              <Spinner decorative /> {waiting ?? 'Preparing the page as it was saved…'}
            </p>
          )
        )}
      </div>
    </div>
  );
}
