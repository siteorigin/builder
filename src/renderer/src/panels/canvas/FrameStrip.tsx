import { Ban, GripVertical, Image, Plus } from 'lucide-react';
import { openInsertSearch } from '../../lib/insert-focus';
import { Spinner } from '../../components/ui';
import { Tooltip } from '../../components/Tooltip';
import { TemplateNoEntries } from './TemplateStrip';
import { PasteHere } from '../CopyPaste';
import type { CanvasSite } from './useCanvasSite';
import type { Drops } from './useDrops';
import type { FrameLoading } from './useFrameLoad';
import type { FrameLayout } from './useFrameLayout';
import type { FrameResize } from './useFrameResize';
import type { FirstPage } from './useFirstPage';
import type { PageIssue } from './pageIssue';
import type { ChromeBasis } from './chromeBasis';
import type { OverlayOutlines } from './overlayOutlines';
import type { StripLayout } from './stripLayout';

/** The strip above the page: what the page or a drag is doing on the left, its screen size on the right. */
export function FrameStrip(canvas: {
  site: CanvasSite;
  drops: Drops;
  load: FrameLoading;
  layout: FrameLayout;
  resize: FrameResize;
  firstPage: FirstPage;
  issue: PageIssue;
  basis: ChromeBasis;
  outlines: OverlayOutlines;
  strip: StripLayout;
}) {
  const { templateMode, studioView, view, state, snapshot, viewport } = canvas.site;
  const { insertDrop, imageDrop, reorder } = canvas.drops;
  const { studioDef } = canvas.load;
  const { stripLeft, labelMeasure, emptyPage } = canvas.layout;
  const { resizing } = canvas.resize;
  const { outlined } = canvas.firstPage;
  const { opening, noEntries } = canvas.issue;
  const { scopeTip, scalePct, frameW, fullLabel, noteLabel, scopeLabel, writeWithAi } = canvas.basis;
  const { firstSel } = canvas.outlines;
  const { stripRoom, labelMode, scopeBeside, labelEnd, stripStart } = canvas.strip;

  return (
    <>
      {/* The strip above the page: what the page is doing on the left, its screen size on the right. */}
      {opening && !outlined && !resizing && !templateMode && (
        <div className="frame-status" ref={stripLeft} style={{ maxWidth: stripRoom }} aria-hidden="true">
          <Spinner decorative />
          <span>Opening {(studioView && studioDef?.name) ?? view?.title ?? 'the page'}…</span>
        </div>
      )}
      {noEntries && state && templateMode && <TemplateNoEntries state={state} mode={templateMode} readOnly={!!snapshot?.readOnly} />}
      <Tooltip
        label={
          labelMode === 'full' || labelMode === 'gone'
            ? undefined
            : labelMode === 'scope' || labelMode === 'beside'
              ? scopeTip
              : scalePct !== 100
                ? `${viewport} px wide, shown at ${scalePct}%`
                : `${viewport} px wide, shown at actual size`
        }
      >
        <div
          className={`frame-width-label${labelMode === 'gone' ? ' gone' : ''}${labelMode === 'beside' ? ` beside-${scopeBeside}` : ''}${resizing ? ' live' : ''}`}
          // On the strip, it ends where the strip does as the canvas shows it (labelEnd), never off the canvas's edge.
          style={labelMode === 'beside' || labelEnd === frameW ? undefined : { insetInlineEnd: frameW - labelEnd }}
        >
          {labelMode === 'full' && fullLabel}
          {labelMode === 'note' && noteLabel}
          {(labelMode === 'scope' || labelMode === 'beside') && scopeLabel}
        </div>
      </Tooltip>
      <span className="frame-width-label measure" ref={labelMeasure} aria-hidden="true">
        <span>
          <b>{viewport}</b>&nbsp;px
        </span>
        <span>{fullLabel}</span>
        <span>{noteLabel}</span>
        <span>{scopeLabel ?? 'Styling phones only'}</span>
      </span>
      {/* A chip parked in the strip (the shared header selected) takes the strip; Layers keeps its own Add sections. */}
      {stripStart && (
        <div className="frame-status empty" ref={stripLeft} style={{ maxWidth: stripRoom }} data-testid="canvas-start-strip">
          <span>{emptyPage ? 'Your first section' : 'Start this page'}</span>
          <button className="link-btn" onClick={openInsertSearch}>
            <Plus /> <span>Add a section</span>
          </button>
          {writeWithAi('link-btn')}
          <PasteHere className="link-btn" />
        </div>
      )}
      {insertDrop && (
        <div
          className={`ov-moving ov-placing${insertDrop.refused ? ' refused' : ''}`}
          ref={stripLeft}
          style={{ maxWidth: stripRoom }}
          data-testid="insert-drop-label"
        >
          {insertDrop.refused ? <Ban /> : insertDrop.moving ? <GripVertical /> : <Plus />}
          <span className="what">{insertDrop.label}</span>
          <span className="sr-only">, </span>
          <span className="hint">Esc to cancel</span>
        </div>
      )}
      {imageDrop && (
        <div
          className={`ov-moving ov-placing${imageDrop.refused ? ' refused' : imageDrop.idle ? ' idle' : ''}`}
          ref={stripLeft}
          style={{ maxWidth: stripRoom }}
          data-testid="image-drop-label"
        >
          {imageDrop.refused ? <Ban /> : <Image />}
          <span className="what">{imageDrop.label}</span>
          <span className="sr-only">, </span>
          <span className="hint">Esc to cancel</span>
        </div>
      )}
      {reorder && firstSel && (
        <div className={`ov-moving${reorder.refused ? ' refused' : ''}`} ref={stripLeft} style={{ maxWidth: stripRoom }} aria-hidden="true">
          {reorder.refused ? <Ban /> : <GripVertical />}
          <span className="what">{reorder.refused ? `Can’t move ${reorder.name} here` : `Moving ${reorder.name}`}</span>
          <span className="hint">Esc to cancel</span>
        </div>
      )}
    </>
  );
}
