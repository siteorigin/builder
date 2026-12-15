import './EditorSkeleton.css';
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { api, useStore } from '../store';
import { useWindowWidth } from './ui';
import { compactSidePanels, dockWaitsAtOpening, fitPanels, toolbarTier } from '../lib/layout';
import { workspaceFor } from '../lib/workspace';
import { useToolbarChrome } from '../lib/window-chrome';

/** An opening shorter than this shows only the outline: its sign of progress starts once the wait is noticeable
 *  (Fluent's one second: under it, no wait animation at all). */
const SIGN_AFTER_MS = 1000;
/** Below this preview width the outline is a phone's page: the menu folded, the hero's words above its picture. */
const NARROW_PAGE = 768;

/**
 * Whether the opening has run long enough to show its sign of progress, and when that sign began, so every outline
 * drawn for one opening (the window's, then the canvas's) sweeps in step rather than starting over.
 */
function useLoadingSign(): { shown: boolean; began: number } {
  const since = useStore((s) => s.openingSince);
  const [ticks, tick] = useState(0);
  const began = since === null ? -Infinity : since + SIGN_AFTER_MS;
  const left = began - performance.now();
  // A timer can wake a fraction of a millisecond early: it then sets another for what is left.
  useEffect(() => {
    if (left <= 0) return;
    const t = setTimeout(() => tick((n) => n + 1), Math.ceil(left) + 1);
    return () => clearTimeout(t);
  }, [since, ticks]); // eslint-disable-line react-hooks/exhaustive-deps
  return { shown: left <= 0, began };
}

/**
 * The page the canvas is about to show, as an outline of a brochure page (its header, a hero of words beside a
 * picture, a row of names, the next section's heading and its cards), drawn at the page's own width and scaled as the
 * frame will be, so a phone-width page is outlined as a phone's and a desktop page fitted to a narrow canvas keeps its
 * desktop layout. It sits where the page will be (the frame's size, under the strip above it), on the canvas's own
 * dotted ground, so the page takes its place without anything moving; on the editor's canvas it is given the frame's
 * own size, and lifts off the page by a short fade once the page has arrived (`leaving`).
 *
 * Its one sign of progress, once the wait is noticeable, is a soft sheen sweeping across the page's shapes. With
 * motion reduced the sheen stays still and the strip above the page says the preview is loading instead; on the
 * editor's canvas the strip is left to the start's own progress (StartupProgress, `caption` off). Decorative: the
 * opening is announced once, by App.
 */
export function CanvasSkeleton({ leaving = false, caption = true }: { leaving?: boolean; caption?: boolean }) {
  const sign = useLoadingSign();
  // A sign showing as the page arrives fades with the outline; one not showing yet never appears during the fade.
  const signedBefore = useRef(false);
  if (!leaving) signedBefore.current = sign.shown;
  const live = sign.shown && (!leaving || signedBefore.current);
  // Where in its sweep the sheen is: set once, when this outline first shows it, from when the opening's sign began.
  const phase = useRef<number | null>(null);
  if (live && phase.current === null)
    phase.current = Number.isFinite(sign.began) ? Math.max(0, Math.round(performance.now() - sign.began)) : 0;
  // The frame's width as the canvas will draw it (useCanvasSize zoom): at Fit the page's own width, narrowed to the
  // pasteboard; at a set zoom, scaled. Its height is the pasteboard's, under the strip (EditorSkeleton.css).
  const viewport = useStore((s) => s.viewport);
  const zoom = useStore((s) => s.zoom);
  const page: CSSProperties = {
    ['--sk-page-w' as string]: zoom === 'fit' ? `min(${viewport}px, 100% - 56px)` : `${viewport * zoom}px`,
    ['--sk-vw' as string]: viewport,
    ['--sk-phase' as string]: `-${phase.current ?? 0}ms`
  };
  return (
    <div className={`canvas-skeleton${leaving ? ' leaving' : ''}`} style={page} aria-hidden="true" data-testid="canvas-skeleton">
      {/* Not on the editor's canvas, whose progress (StartupProgress) says where the wait has got to in its place. */}
      {live && caption && <p className="sk-caption">Loading preview…</p>}
      <div className={`sk-page${live ? ' live' : ''}`} data-layout={viewport < NARROW_PAGE ? 'narrow' : 'wide'}>
        <div className="sk-sheet">
          <div className="sk-nav">
            <span className="sk-bar sk-logo" />
            <span className="sk-links">
              <span className="sk-bar" />
              <span className="sk-bar" />
              <span className="sk-bar" />
              <span className="sk-bar sk-cta" />
            </span>
            <span className="sk-menu" />
          </div>
          <div className="sk-hero">
            <div className="sk-copy">
              <span className="sk-bar sk-kicker" />
              <span className="sk-bar sk-heading" />
              <span className="sk-bar sk-heading" />
              <span className="sk-bar sk-heading" />
              <span className="sk-bar sk-text" />
              <span className="sk-bar sk-text" />
              <span className="sk-bar sk-text" />
              <span className="sk-bar sk-text" />
              <span className="sk-actions">
                <span className="sk-bar sk-button" />
                <span className="sk-bar sk-button ghost" />
              </span>
            </div>
            <span className="sk-media" />
          </div>
          <div className="sk-band">
            <span className="sk-bar sk-text" />
            <span className="sk-logos">
              <span className="sk-bar" />
              <span className="sk-bar" />
              <span className="sk-bar" />
              <span className="sk-bar" />
              <span className="sk-bar" />
            </span>
          </div>
          <div className="sk-next">
            <span className="sk-bar sk-kicker" />
            <span className="sk-bar sk-heading" />
            <span className="sk-bar sk-heading" />
          </div>
          <div className="sk-cards">
            {[0, 1, 2].map((i) => (
              <span key={i} className="sk-card">
                <span className="sk-bar sk-icon" />
                <span className="sk-bar sk-title" />
                <span className="sk-bar sk-text" />
                <span className="sk-bar sk-text" />
              </span>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

/** A panel's rows, of varying length, as a list of pages or a panel of fields reads. */
function Rows({ widths }: { widths: number[] }) {
  return (
    <div className="sk-rows">
      {widths.map((w, i) => (
        <span key={i} className="sk-bar" style={{ width: `${w}%` }} />
      ))}
    </div>
  );
}

/**
 * The editor's outline while a project opens: its toolbar, the two rails, the sidebar, the canvas and the right panel
 * at the widths the editor will draw them (lib/layout fitPanels, toolbarTier), so the editor replaces it in place. Shown
 * from the click on a recent project until the editor itself can show (App). Nothing in it takes focus or is read out.
 */
export function EditorSkeleton({ name }: { name: string | null }) {
  const windowWidth = useWindowWidth();
  // Before the snapshot the panels are at the store's starting values; once it is here, at the project's own widths,
  // with its own panels open.
  const leftTab = useStore((s) => s.leftTab);
  const leftWidth = useStore((s) => s.leftWidth);
  const rightWidth = useStore((s) => s.rightWidth);
  const aiOpen = useStore((s) => s.aiOpen);
  const viewport = useStore((s) => s.viewport);
  const zoom = useStore((s) => s.zoom);
  // As the editor will draw them (#3008): the AI column where the project was left with it, else the right panel, which
  // a project opens with whatever the last one did with it (App), unless it opens into the SEO view or the writer, which
  // the panel steps aside for (#2899), or into a narrow window, where it waits for the first pick on the canvas (#3765).
  // A compact window holds one panel in all, and the right side's keeps it (Editor).
  const showAi = aiOpen;
  const showDock = !showAi && !workspaceFor(leftTab) && !dockWaitsAtOpening(windowWidth, { leftWidth, rightWidth, viewport, zoom });
  const showLeft = !!leftTab && !((showAi || showDock) && compactSidePanels(windowWidth));
  // The right side has one width, whichever of its sections shows (#3021).
  const shown = fitPanels(windowWidth, { left: showLeft ? leftWidth : null, right: showAi || showDock ? rightWidth : null });
  const mac = api.platform === 'darwin';
  const chrome = useToolbarChrome();
  return (
    <div className="editor-skeleton" aria-hidden="true" inert data-testid="editor-skeleton">
      <div className={`sk-toolbar${mac ? ' mac' : ''}`} data-tier={toolbarTier(windowWidth, chrome)}>
        {/* What is known already is shown as itself: the project's name, where the toolbar will put it. */}
        <div className="sk-toolbar-start">
          <span className="sk-bar sk-icon" />
          {name ? <span className="sk-name">{name}</span> : <span className="sk-bar sk-title" />}
        </div>
        <div className="sk-toolbar-mid">
          <span className="sk-bar sk-segment" />
          <span className="sk-bar sk-field" />
        </div>
        <div className="sk-toolbar-end">
          <span className="sk-bar sk-icon" />
          <span className="sk-bar sk-icon" />
          <span className="sk-bar sk-action" />
        </div>
      </div>
      <div className="sk-workspace">
        <div className="sk-rail">
          {/* The rail's page tools, then its workspaces under a rule (panels/Rail). */}
          {[0, 1, 2, 3].map((i) => (
            <span key={i} className="sk-bar sk-rail-btn" />
          ))}
          <span className="sk-rail-sep" />
          {[4, 5].map((i) => (
            <span key={i} className="sk-bar sk-rail-btn" />
          ))}
        </div>
        {showLeft && (
          <div className="sk-side" style={{ width: shown.left }}>
            <div className="sk-head">
              <span className="sk-bar sk-head-title" />
            </div>
            <Rows widths={[72, 58, 64, 46, 52]} />
          </div>
        )}
        {/* The page's outline is drawn left to right, as the canvas draws the page (#4564). */}
        <div className="sk-canvas" dir="ltr">
          <CanvasSkeleton />
        </div>
        {showDock && (
          <div className="sk-dock" style={{ width: shown.right }}>
            <div className="sk-head">
              <span className="sk-bar sk-head-title" />
            </div>
            <Rows widths={[40, 88, 32, 88, 54]} />
          </div>
        )}
        {showAi && (
          <div className="sk-dock sk-ai" style={{ width: shown.right }}>
            <div className="sk-head">
              <span className="sk-bar sk-head-title" />
            </div>
            <Rows widths={[64, 82, 48]} />
          </div>
        )}
        <div className="sk-rail sk-rail-right">
          {/* The right rail's AI, then the right panel's views under a rule (panels/RightRail). */}
          <span className="sk-bar sk-rail-btn" />
          <span className="sk-rail-sep" />
          {[0, 1].map((i) => (
            <span key={i} className="sk-bar sk-rail-btn" />
          ))}
        </div>
      </div>
      <div className="sk-status" />
    </div>
  );
}
