import { ArrowLeft, ArrowRight, Eye, ExternalLink, Pencil } from 'lucide-react';
import { canOpenInBrowser, openPreviewInBrowser } from '../../lib/open-in-browser';
import { getState, setState } from '../../store';
import { setMode } from '../../lib/actions';
import { Tooltip } from '../../components/Tooltip';
import { stepTarget } from '../../lib/preview-history';
import type { CanvasSite } from './useCanvasSite';
import type { FrameLoading } from './useFrameLoad';
import type { CanvasBars } from './useCanvasFoot';
import type { PreviewAddress } from './usePreviewAddress';
import type { VisitorSteps } from './useVisitorSteps';

/** The bar shown while previewing: the visitor's steps and address, and the way back to editing. */
export function PreviewingBar(canvas: {
  site: CanvasSite;
  load: FrameLoading;
  bars: CanvasBars;
  visitor: PreviewAddress;
  steps: VisitorSteps;
}) {
  const { mode, studioView, entryPreview } = canvas.site;
  const { studioDef } = canvas.load;
  const { pillRef, exitRef } = canvas.bars;
  const { journey, addressRef, elided, setAddressOpen, addressOpen, address } = canvas.visitor;
  const { step } = canvas.steps;

  return (
    <>
      {mode === 'preview' && (
        <div ref={pillRef} className="preview-pill" role="group" aria-label="Preview">
          <Tooltip
            state={
              studioView
                ? 'The component works as it will for visitors. Links to other addresses stay here.'
                : 'Links and menus work as they will for visitors'
            }
          >
            <span className="pill-note">
              <Eye aria-hidden="true" /> <span className="pill-word">Previewing</span>
            </span>
          </Tooltip>
          {/* A component on its own has no address and no pages to step through. */}
          {studioView ? (
            <Tooltip label={studioDef?.name} clipped>
              <span className="pill-name">{studioDef?.name}</span>
            </Tooltip>
          ) : (
            <>
              {/* Not natively disabled: a step that reaches the end of the journey keeps keyboard focus. */}
              <Tooltip label="Back" shortcut="back" side="top">
                <button
                  className="pill-step"
                  aria-label="Back"
                  aria-disabled={!stepTarget(journey, 'back') || undefined}
                  onClick={() => step('back')}
                >
                  <ArrowLeft />
                </button>
              </Tooltip>
              <Tooltip label="Forward" shortcut="forward" side="top">
                <button
                  className="pill-step"
                  aria-label="Forward"
                  aria-disabled={!stepTarget(journey, 'forward') || undefined}
                  onClick={() => step('forward')}
                >
                  <ArrowRight />
                </button>
              </Tooltip>
              {/* The address the visitor is at, #section included. Stays mounted, so it is announced as it changes. One
                that does not fit takes focus, which shows it in full for anyone not using a pointer. */}
              <output
                ref={addressRef}
                className="pill-address"
                aria-label="Page address"
                tabIndex={elided ? 0 : undefined}
                // The pointer resting on one that is cut short reads it whole too, as the keyboard's focus does.
                onPointerEnter={(e) => e.pointerType !== 'touch' && setAddressOpen(!!elided)}
                onPointerLeave={(e) => !e.currentTarget.matches(':focus-visible') && setAddressOpen(false)}
                onFocus={(e) => setAddressOpen(e.currentTarget.matches(':focus-visible'))}
                onKeyDown={(e) => {
                  if (e.key !== 'Escape' || !elided || !addressOpen) return;
                  // Escape puts the full address away with focus left where it is (WCAG 1.4.13); the next focus shows it again.
                  e.stopPropagation();
                  setAddressOpen(false);
                }}
                onBlur={() => setAddressOpen(false)}
              >
                {elided ? (
                  <>
                    <span className="sr-only">{address}</span>
                    <span aria-hidden="true">{elided}</span>
                  </>
                ) : (
                  address
                )}
              </output>
            </>
          )}
          {!studioView && canOpenInBrowser(getState()) && (
            <Tooltip label="Open in browser">
              <button data-external-link className="pill-step" aria-label="Open in browser" onClick={openPreviewInBrowser}>
                <ExternalLink />
              </button>
            </Tooltip>
          )}
          <button ref={exitRef} onClick={() => (entryPreview ? setState({ postView: 'write', leftTab: 'posts' }) : setMode('edit'))}>
            <Pencil size={13} /> {entryPreview ? 'Back to writing' : 'Back to editing'}
          </button>
        </div>
      )}
    </>
  );
}
