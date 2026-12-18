import './Canvas.css';
import { CommentPinBar, CommentPinLayer } from '../components/CommentPins';
import { PersonalizeCard } from './PersonalizeCard';
import { ShopViewNotice } from './canvas/ShopViewNotice';
import { setState, type OverlayState } from '../store';
import { marksAnnouncement, SpotlightPrompts } from './CanvasMarks';
import { StudioBoard } from './StudioBoard';
import { ComponentPreviewPane } from './ComponentPreviewPane';
import { setShownPageReturn } from '../lib/actions';
import { PreviewStatus } from './PreviewStatus';
import { CanvasSkeleton } from '../components/EditorSkeleton';
import { PROGRESS_LEAST, StartupProgress } from './StartupProgress';
import { practiceSentNote } from '../lib/form-practice';
import { FormPractice } from './FormPractice';
import { QuickInsert } from './QuickInsert';
import { pointLabel } from '../lib/inline-insert';
import { perfCount } from '../lib/perf';
import { TemplateStrip } from './canvas/TemplateStrip';
import { showEditedPage } from './canvas/navigation';
import { CanvasChrome } from './canvas/CanvasChrome';
import { useCanvasSite } from './canvas/useCanvasSite';
import { useAiAtWork } from './canvas/useAiAtWork';
import { useFrameSession } from './canvas/useFrameSession';
import { usePageMeasures } from './canvas/usePageMeasures';
import { usePageProblem } from './canvas/usePageProblem';
import { useSelectionAids } from './canvas/useSelectionAids';
import { useOpenEdits } from './canvas/useOpenEdits';
import { useArrivalCue } from './canvas/useArrivalCue';
import { useHoverMarks } from './canvas/useHoverMarks';
import { useDrops } from './canvas/useDrops';
import { useFrameLoad } from './canvas/useFrameLoad';
import { useCanvasSize } from './canvas/useCanvasSize';
import { usePracticeForms } from './canvas/usePracticeForms';
import { useCanvasFoot, FRAME_LABEL } from './canvas/useCanvasFoot';
import { usePreviewAddress } from './canvas/usePreviewAddress';
import { useFrameLayout } from './canvas/useFrameLayout';
import { useColumnGrid } from './canvas/useColumnGrid';
import { useFrameReaders } from './canvas/useFrameReaders';
import { useFrameRecovery } from './canvas/useFrameRecovery';
import { useOutlineGhost } from './canvas/useOutlineGhost';
import { useFrameReloads } from './canvas/useFrameReloads';
import { useTextEditing } from './canvas/useTextEditing';
import { useStudioPreview } from './canvas/useStudioPreview';
import { useStuckPage } from './canvas/useStuckPage';
import { usePageTracking } from './canvas/usePageTracking';
import { usePageVisits } from './canvas/usePageVisits';
import { selectionMenu } from './canvas/selectionMenu';
import { useFrameMessages } from './canvas/useFrameMessages';
import { useTrackingUpdates } from './canvas/useTrackingUpdates';
import { useShowOnPage } from './canvas/useShowOnPage';
import { usePageSync } from './canvas/usePageSync';
import { useVisitorSteps } from './canvas/useVisitorSteps';
import { usePreviewSinks } from './canvas/usePreviewSinks';
import { useShownPage } from './canvas/useShownPage';
import { canvasDrop } from './canvas/canvasDrop';
import { useSelectionMoves } from './canvas/useSelectionMoves';
import { useInsertDrag } from './canvas/useInsertDrag';
import { useAssetDrag } from './canvas/useAssetDrag';
import { useFrameResize } from './canvas/useFrameResize';
import { useFirstPage } from './canvas/useFirstPage';
import { pageIssue } from './canvas/pageIssue';
import { chromeBasis } from './canvas/chromeBasis';
import { PageFrames } from './canvas/PageFrames';
import { overlayOutlines } from './canvas/overlayOutlines';
import { overlayControls } from './canvas/overlayControls';
import { stripLayout } from './canvas/stripLayout';
import { FrameStrip } from './canvas/FrameStrip';
import { PageMarks } from './canvas/PageMarks';
import { OutlineMarks } from './canvas/OutlineMarks';
import { HoverName } from './canvas/HoverName';
import { AddButtons } from './canvas/AddButtons';
import { SpacingMarks } from './canvas/SpacingMarks';
import { DropMarks } from './canvas/DropMarks';
import { SlotRegions } from './canvas/SlotRegions';
import { EmptyPageCard } from './canvas/EmptyPageCard';
import { SelectionToolbar } from './canvas/SelectionToolbar';
import { canvasKeyboard } from './canvas/canvasKeyboard';
import { PreviewingBar } from './canvas/PreviewingBar';
import { PageProblemCard } from './canvas/PageProblemCard';
import { AiAtWorkCard } from './canvas/AiAtWorkCard';
import { DragGhosts } from './canvas/DragGhosts';

export { frameTextFocus, inlineEdit } from './canvas/inline-edit-state';
export { showEditedPage, stepVisitor, visitAddress } from './canvas/navigation';
export { SelectionChip } from './canvas/SelectionChrome';

setShownPageReturn(showEditedPage);

/** How far down the pasteboard starts under a collection layout's band (8px above it, 42px high), in screen pixels. */
const TEMPLATE_BAND_ROOM = 50;
/** The narrowest the band is drawn, room permitting: over a narrower frame (a phone's) it is centred and wider than the
 *  page, so its words and the entry's title keep their room. */
const TEMPLATE_BAND_MIN = 960;

/**
 * The canvas: the page in its frame, and what the editor draws and does over it. Each step below reads the ones before
 * it, and their effects run in this order, so they are called in it; what they work out is drawn by the views at the end.
 * A new piece of the canvas goes in the step it belongs to, not here.
 */
export function Canvas() {
  // Each render of the canvas, for the performance harness (scripts/perf/README.md, the `canvas` scenario).
  perfCount('canvas.renders');
  const site = useCanvasSite();
  const ai = useAiAtWork();
  const frame = useFrameSession({ site });
  const measures = usePageMeasures({ frame });
  const problem = usePageProblem({ frame });
  const aids = useSelectionAids({ site, frame, measures });
  const edits = useOpenEdits();
  const cues = useArrivalCue({ site });
  const hovers = useHoverMarks();
  const drops = useDrops({ frame });
  const load = useFrameLoad({ site, frame, problem });
  const pane = useCanvasSize({ site, frame });
  const sends = usePracticeForms({ site, frame });
  const bars = useCanvasFoot({ site, ai, frame, problem, pane });
  const visitor = usePreviewAddress({ site });
  const layout = useFrameLayout({ site, frame, problem, edits, load, pane, bars });
  const grid = useColumnGrid({ site, frame });
  useFrameReaders({ frame, measures, edits });
  const recovery = useFrameRecovery({ site, frame, problem, load });
  const ghost = useOutlineGhost({ frame, edits });
  const reloads = useFrameReloads({ site, frame });
  const typing = useTextEditing({ site, frame, measures, aids, edits, load, pane, visitor, reloads });
  useStudioPreview({ site, frame, measures, problem, edits, load, typing });
  const stuck = useStuckPage({ site, frame, problem, load, typing });
  const tracking = usePageTracking({ frame, measures, hovers });
  const visits = usePageVisits({ frame, problem, visitor, recovery, stuck });
  const menus = selectionMenu({ site, frame, measures, aids, typing });
  useFrameMessages({
    site,
    frame,
    measures,
    problem,
    edits,
    cues,
    hovers,
    drops,
    load,
    pane,
    sends,
    visitor,
    grid,
    recovery,
    ghost,
    reloads,
    typing,
    stuck,
    tracking,
    visits,
    menus
  });
  const updates = useTrackingUpdates({ site, frame, measures, hovers, drops, load, tracking });
  useShowOnPage({ site, frame, measures, cues, drops });
  usePageSync({ site, frame, measures, load, pane, sends, tracking });
  const steps = useVisitorSteps({ site, frame, visitor, visits });
  usePreviewSinks({ frame, measures });
  useShownPage({ site, frame, measures, load, visits });
  const dropping = canvasDrop({ frame, measures, drops, load });
  const moves = useSelectionMoves({ frame, measures, aids, drops, load, pane, typing, dropping });
  const inserts = useInsertDrag({ site, frame, measures, drops, load, dropping });
  useAssetDrag({ site, frame, measures, drops });
  const resize = useFrameResize({ site, drops, load, pane });
  const firstPage = useFirstPage({ site, frame, measures, problem, load, pane, bars, layout, resize });
  const {
    snapshot,
    mode,
    workspaceKey,
    frameReady,
    selection,
    runtime,
    editorDir,
    viewport,
    zoomSetting,
    view,
    studioView,
    origin,
    state,
    templateMode,
    url,
    frameScheme
  } = site;
  const { canvasRef, formsView, scrollRef, keptShownRef, wrapRef, session } = frame;
  const { retrying } = problem;
  const { announcement, menu } = aids;
  const { startedEdit, openEdit } = edits;
  const { peerMarks } = hovers;
  const { keepAddFocus, reorder, insertDrop, imageDrop, adding } = drops;
  const { boardShown, studioDef, studioScheme, themeShown, initialSrc, leavingFrame } = load;
  const { scrollView, size, measureScrollView } = pane;
  const {
    formsShown,
    forms,
    shownForms,
    practice,
    setPractice,
    lastSend,
    liveRequest,
    liveTest,
    practiceFolded,
    setPracticeFolded,
    marked,
    markForm,
    practiceAside
  } = sends;
  const { foot, footRef, practiceMax, footRoom } = bars;
  const { elided, addressOpen, address } = visitor;
  const { measureLabels, measureEmptyCard, labelW, editScope, layoutSaid, layoutBand, frameH, nudge } = layout;
  const { gridSaid } = grid;
  const { ghostKey, ghostChanged } = ghost;
  const { markHoverOutlined, marksOnFrame } = tracking;
  const { sitePreview } = steps;
  const { chooseAdd, closeAdd } = inserts;
  const { resizing, frameHandle } = resize;
  const { slowWait, outlined, outlineDrawn, fadingOutline, pageArriving, progress, waitBegan, keptShown } = firstPage;

  if (!snapshot) return <div className="canvas" dir="ltr" />;

  const issue = pageIssue({ site, frame, problem, load, recovery });
  const basis = chromeBasis({ site, ai, frame, measures, aids, edits, cues, drops, pane, layout, grid, updates, resize, firstPage, issue });
  const keyboard = canvasKeyboard({ site, aids, load });
  const { opening, staleFrame } = issue;
  const { selShared, spaceDesc, frameW, customWidth, z } = basis;
  const { canvasKeys, onCanvasKey } = keyboard;

  /** After each commit of what CanvasChrome draws, which it makes without the canvas on a hover or scroll frame. */
  const chromeCommitted = () => {
    keepAddFocus();
    measureLabels();
    measureEmptyCard();
    markHoverOutlined();
  };
  // The page with what is laid over it: the frame and the picture kept of it, as this render has them. Made here, not as
  // the chrome is drawn, so a hover or scroll frame never draws the page's frame again.
  const frameNode = (
    <PageFrames site={site} frame={frame} drops={drops} load={load} layout={layout} firstPage={firstPage} issue={issue} basis={basis} />
  );
  /**
   * What is drawn over the page from where the page says its outlines are and what the pointer is over: the hover's
   * outline and name, the selection's outlines, chip and Add buttons, and the strip above the page they share. Both
   * change many times a second (every frame while the page scrolls), so only CanvasChrome reads them, and draws this
   * again for each change without the rest of the canvas (#3885). Bound again on each render of the canvas, so it
   * reads that render's state.
   */
  const chrome = (overlay: OverlayState) => {
    const outlines = overlayOutlines({ overlay, site, frame, measures, aids, edits, hovers, drops, layout, ghost, resize, issue, basis });
    const controls = overlayControls({
      overlay,
      site,
      measures,
      aids,
      edits,
      hovers,
      drops,
      pane,
      layout,
      updates,
      resize,
      basis,
      outlines
    });
    const strip = stripLayout({ site, drops, pane, layout, resize, firstPage, issue, basis, outlines, controls });
    return {
      ghost: ghostKey.current,
      node: (
        <>
          <FrameStrip
            site={site}
            drops={drops}
            load={load}
            layout={layout}
            resize={resize}
            firstPage={firstPage}
            issue={issue}
            basis={basis}
            outlines={outlines}
            strip={strip}
          />
          {/* Before the page in the order Tab takes (#4151), so the selection's toolbar and its Add buttons are reached from
              the canvas without passing through every link on the page. Drawn over it all the same (its z-index). */}
          <div className={`overlay-layer${outlines.inkPaged ? ' paged' : ''}`}>
            <div className="overlay-clip">
              <PageMarks
                overlay={overlay}
                site={site}
                hovers={hovers}
                layout={layout}
                grid={grid}
                tracking={tracking}
                updates={updates}
                moves={moves}
                issue={issue}
                basis={basis}
                controls={controls}
              />
              <OutlineMarks site={site} edits={edits} cues={cues} drops={drops} basis={basis} outlines={outlines} controls={controls} />
              <HoverName
                overlay={overlay}
                site={site}
                hovers={hovers}
                layout={layout}
                tracking={tracking}
                visits={visits}
                basis={basis}
                outlines={outlines}
                controls={controls}
              />
              <AddButtons frame={frame} hovers={hovers} drops={drops} tracking={tracking} inserts={inserts} controls={controls} />
              <SpacingMarks
                overlay={overlay}
                site={site}
                frame={frame}
                measures={measures}
                drops={drops}
                load={load}
                pane={pane}
                layout={layout}
                grid={grid}
                basis={basis}
                outlines={outlines}
                controls={controls}
              />
              <DropMarks drops={drops} basis={basis} />
              <SlotRegions overlay={overlay} site={site} drops={drops} layout={layout} issue={issue} basis={basis} controls={controls} />
            </div>
            <EmptyPageCard site={site} ai={ai} layout={layout} issue={issue} basis={basis} outlines={outlines} />
            <SelectionToolbar
              overlay={overlay}
              site={site}
              frame={frame}
              measures={measures}
              aids={aids}
              edits={edits}
              drops={drops}
              layout={layout}
              typing={typing}
              menus={menus}
              moves={moves}
              resize={resize}
              basis={basis}
              outlines={outlines}
              controls={controls}
              strip={strip}
              hovers={hovers}
            />
          </div>
          {frameNode}
        </>
      )
    };
  };

  return (
    // The page is drawn left to right, as it is placed and measured, whichever way the editor reads (#4564); its foot and
    // state card are the editor's own and read its way.
    <main
      ref={canvasRef}
      dir="ltr"
      tabIndex={-1}
      data-keys={canvasKeys ? 'selection' : undefined}
      onKeyDown={onCanvasKey}
      className={`canvas${mode === 'edit' ? ' edit-mode' : ''}${selShared ? ' sel-shared' : ''}${reorder ? ' reordering' : ''}${insertDrop || imageDrop ? ' placing' : ''}${resizing ? ' resizing' : ''}`}
      aria-label="Website preview"
      // How high the foot stands, for the state card to keep clear of (PreviewStatus.css).
      style={{ '--foot-top': `${foot.top}px` } as React.CSSProperties}
      // Read by the test driver's UI snapshots (tests/driver): which opening of a project this is, whether the frame's
      // page is ready, the selection as the editor holds it, and where it shows on the page as the page's own element
      // ids (absent: nothing selected; empty: a selection with no place on this page).
      data-opening={workspaceKey}
      data-frame={frameReady ? 'ready' : 'loading'}
      data-selected-ref={selection ? JSON.stringify(selection) : undefined}
      data-selection={selection ? (spaceDesc ? JSON.stringify(spaceDesc) : '') : undefined}
    >
      {runtime.state !== 'ready' && (
        <div className="canvas-state" dir={editorDir}>
          <PreviewStatus runtime={runtime} slow={slowWait} outlined={outlined} />
        </div>
      )}
      {(outlineDrawn || fadingOutline || pageArriving) && <CanvasSkeleton leaving={!outlineDrawn} caption={false} />}
      {progress && (
        <StartupProgress
          // Each opening's own: another project opened mid-wait starts its timing and its bar afresh.
          key={workspaceKey}
          progress={progress}
          since={waitBegan.current.at}
          viewport={viewport}
          zoom={zoomSetting}
          // The frame holding the picture's place is measured; its width label, for a width between the presets, keeps
          // the strip's right-hand end when both fit (the chrome's labelMode).
          at={
            keptShown && scrollView
              ? {
                  left: Math.max(0, -scrollView.left),
                  room: frameW - (customWidth && PROGRESS_LEAST + 12 + labelW.note <= frameW ? labelW.note + 12 : 0)
                }
              : null
          }
        />
      )}
      {/* Said in the strip above the page (see FrameStrip), and here for screen readers. The project's first
          page is part of its opening, which App announces. */}
      <p className="sr-only" role="status">
        {opening && !outlined ? `Opening ${view?.title ?? 'the page'}…` : ''}
      </p>
      <p className="sr-only" role="status">
        {announcement}
      </p>
      <p className="sr-only" role="status">
        {startedEdit === openEdit ? editScope?.full : null}
      </p>
      {/* The canvas's foot: one column of bars, bottom-up from its floor (Canvas.css). In tab order the Previewing bar
          comes first, then a page problem (recovery close at hand), Form practice and the AI's notice. */}
      <div ref={footRef} className="canvas-foot" dir={editorDir}>
        <CommentPinBar />
        {/* Its brief and request belong to the opening it was shown in. */}
        <PersonalizeCard key={workspaceKey} />
        <PreviewingBar site={site} load={load} bars={bars} visitor={visitor} steps={steps} />
        {/* The shop shown as visitors see it without a store (#6474), with the way back to the samples. */}
        {!studioView && <ShopViewNotice dir={editorDir} />}
        {/* The whole of an address too long for its slot, while a keyboard user is on it: a row of the foot just above
            the bar, so it lifts the bars over it rather than covering them, and the page and the notices keep clear of
            it as of any bar. Escape puts it away with focus left on the address. */}
        {sitePreview && elided && addressOpen && (
          <div className="pill-address-full" aria-hidden="true">
            {address}
          </div>
        )}
        <PageProblemCard site={site} problem={problem} bars={bars} issue={issue} />
        <p className="sr-only" role="status">
          {layoutSaid}
        </p>
        <p className="sr-only" role="status">
          {gridSaid}
        </p>
        {/* Said once when a page with forms opens, for an author whose focus stays in the page and never meets the panel. */}
        <p className="sr-only" role="status">
          {formsShown ? `Form sends are practice in Preview. ${practiceSentNote(forms, origin, !!studioView)}` : ''}
        </p>
        {formsShown && (
          <FormPractice
            key={formsView}
            forms={shownForms}
            sentNote={practiceSentNote(forms, origin, !!studioView)}
            practice={practice}
            onPractice={setPractice}
            last={lastSend}
            liveBusy={!!liveRequest}
            onLiveTest={liveTest}
            folded={practiceFolded}
            onFold={setPracticeFolded}
            maxHeight={practiceMax}
            previewOrigin={origin}
            marked={marked}
            onMark={markForm}
            aside={practiceAside}
          />
        )}
        <AiAtWorkCard ai={ai} bars={bars} />
      </div>
      {/* Over the pasteboard, never scrolled away, at every zoom and through every drag, and while the preview is not
          running. Stays while another entry opens, so the entry picker keeps focus as the author steps through
          entries. As wide as the frame within the canvas's margins, and at least wide enough for its words, so it is
          centred over a narrow frame. */}
      {layoutBand && state && templateMode && (
        <TemplateStrip
          state={state}
          mode={templateMode}
          width={Math.max(0, Math.min(Math.max(frameW, TEMPLATE_BAND_MIN), size.w - 56))}
          left={size.w / 2}
          opening={opening}
        />
      )}
      {/* Above the canvas's foot, whose notices (the AI at work, a page problem) stay in view and in reach. */}
      {boardShown && (
        <StudioBoard def={studioDef!} url={url} viewport={viewport} scheme={frameScheme} palette={studioScheme} bottom={foot.top} />
      )}
      {themeShown && <ComponentPreviewPane url={url} viewport={viewport} scheme={frameScheme} bottom={foot.top} />}
      <div
        // While the first page is on its way the page under the pointer takes no clicks (the frame is inert under the
        // outline or the picture standing in, so neither can show a cursor of its own): the pointer says so.
        className={`canvas-scroll${outlined ? ' first-wait' : ''}`}
        inert={boardShown || themeShown || undefined}
        style={
          layoutBand || footRoom
            ? { top: layoutBand ? TEMPLATE_BAND_ROOM : undefined, bottom: footRoom || undefined, paddingBottom: footRoom ? 0 : undefined }
            : undefined
        }
        ref={scrollRef}
        onScroll={measureScrollView}
        // Not through the picture kept of the first page, which takes no clicks (#1766): it would forget the page's place.
        onMouseDown={(e) => e.target === e.currentTarget && !keptShownRef.current && setState({ selection: null })}
      >
        {((url && initialSrc) || keptShown || leavingFrame) && (
          // Under the outline, the page loading is out of reach, to screen readers too, until it is the one shown. The
          // picture kept of it is drawn in the frame's place before the preview has a page to give the frame (#1766).
          <div
            className={`frame-wrap${staleFrame && !keptShown ? ' stale' : ''}${opening || retrying ? ' waiting' : ''}`}
            inert={outlined || undefined}
            ref={wrapRef}
            style={{
              width: frameW,
              height: frameH * z,
              marginTop: FRAME_LABEL,
              // A relative offset, not a transform, so the wrap makes no stacking context of its own: the preview's
              // width grips in it stand over the panel seams beside the canvas (Canvas.css, .frame-handle).
              // Keep the offset effective even before the stylesheet loads. Otherwise each measure adds the same fraction again.
              position: 'relative',
              left: nudge.x ? -nudge.x : undefined,
              top: nudge.y ? -nudge.y : undefined
            }}
          >
            <CanvasChrome render={chrome} session={session} onGhost={ghostChanged} onCommit={chromeCommitted} />
            {/* The comment pins on the page (#4547), over the editor's marks. */}
            {!staleFrame && marksOnFrame() && <CommentPinLayer z={z} width={frameW} height={frameH * z} />}
            {/* A guest pointed at another page: who, where, and a way there (#768). */}
            <SpotlightPrompts away={peerMarks.away} />
            <span className="sr-only" role="status">
              {marksAnnouncement(peerMarks.marks, peerMarks.away)}
            </span>
            {/* Not while the page is outlined: drawn over, they would still take focus and a drag. Nor under Component
                Studio's board or a theme component's preview: the grips stand over the panel seams (above the wrap's
                stacking), so they would be drawn across the designs covering the canvas (#5924). */}
            {!outlined && !boardShown && !themeShown && frameHandle('left')}
            {!outlined && !boardShown && !themeShown && frameHandle('right')}
          </div>
        )}
      </div>
      {menu.node}
      {adding && (
        <QuickInsert
          title={pointLabel(adding.point)}
          search={adding.point.role === 'section' ? 'Search sections' : 'Search elements'}
          items={adding.items}
          anchor={adding.anchor}
          trigger={adding.trigger}
          empty={adding.empty}
          refused={adding.refused}
          onChoose={chooseAdd}
          onClose={closeAdd}
        />
      )}
      <DragGhosts drops={drops} basis={basis} />
    </main>
  );
}
