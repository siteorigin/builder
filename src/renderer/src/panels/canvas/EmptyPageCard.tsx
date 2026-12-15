import { Plus } from 'lucide-react';
import { openInsertSearch } from '../../lib/insert-focus';
import { PasteHere } from '../CopyPaste';
import type { CanvasSite } from './useCanvasSite';
import type { AiAtWork } from './useAiAtWork';
import type { FrameLayout } from './useFrameLayout';
import type { PageIssue } from './pageIssue';
import type { ChromeBasis } from './chromeBasis';
import type { OverlayOutlines } from './overlayOutlines';

/** The first steps offered on a page with no sections. */
export function EmptyPageCard(canvas: {
  site: CanvasSite;
  ai: AiAtWork;
  layout: FrameLayout;
  issue: PageIssue;
  basis: ChromeBasis;
  outlines: OverlayOutlines;
}) {
  const { snapshot } = canvas.site;
  const { writesWithAi } = canvas.ai;
  const { emptyPage, emptyCardRef } = canvas.layout;
  const { staleFrame } = canvas.issue;
  const { z, writeWithAi } = canvas.basis;
  const { emptyFits, emptyAt } = canvas.outlines;

  return (
    <>
      {emptyPage && !staleFrame && emptyFits && (
        <div className="canvas-empty" style={{ top: emptyAt! * z + 24 }}>
          <div
            className="canvas-card empty-card"
            ref={emptyCardRef}
            role="group"
            aria-labelledby="canvas-empty-title"
            data-testid="canvas-empty-page"
          >
            <h3 id="canvas-empty-title">This page has no sections yet</h3>
            <p>
              {snapshot?.readOnly || !writesWithAi
                ? 'Add a first section to start building it.'
                : 'Add a first section, or write it with AI.'}{' '}
              Visitors never see this note.
            </p>
            <div className="empty-actions">
              <button className="btn btn-primary" onClick={openInsertSearch}>
                <Plus /> Add a section
              </button>
              {writeWithAi('btn')}
              <PasteHere className="btn" />
            </div>
          </div>
        </div>
      )}
    </>
  );
}
