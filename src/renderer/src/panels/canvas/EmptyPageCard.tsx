import { useMemo, useRef, type CSSProperties } from 'react';
import { Plus } from 'lucide-react';
import { findSiteTheme } from '@catalogue/index';
import { siteLookVars } from '@catalogue/site-look';
import { openInsertSearch } from '../../lib/insert-focus';
import { insertHere, insertionPoint } from '../../lib/actions';
import { getState } from '../../store';
import { fieldControl, firstInspectorControl } from '../../lib/inspector-focus';
import { PasteHere } from '../CopyPaste';
import { SectionPicture } from '../../components/SectionPicture';
import { firstSections, type FirstSection } from './firstSections';
import type { CanvasSite } from './useCanvasSite';
import type { AiAtWork } from './useAiAtWork';
import type { FrameLayout } from './useFrameLayout';
import type { PageIssue } from './pageIssue';
import type { ChromeBasis } from './chromeBasis';
import type { OverlayOutlines } from './overlayOutlines';

/**
 * A page with no sections (#6759): the room between its header and footer drawn as the place its first section goes,
 * outlined in the site's own colours with its heading in the site's display face, as New project pictured the blank
 * site. In it, a few of the theme's opening sections to start from, each inserted with one click, and the other ways
 * in: every section in Insert, writing it with AI, pasting. Nothing goes on the page until one is chosen, and all of
 * it goes once the page has a section. Editor chrome, drawn over the page: visitors never see it.
 */
export function EmptyPageCard(canvas: {
  site: CanvasSite;
  ai: AiAtWork;
  layout: FrameLayout;
  issue: PageIssue;
  basis: ChromeBasis;
  outlines: OverlayOutlines;
}) {
  const { snapshot, pageId } = canvas.site;
  const { writesWithAi } = canvas.ai;
  const { emptyPage, emptyCardRef, frameH } = canvas.layout;
  const { staleFrame } = canvas.issue;
  const { z, writeWithAi } = canvas.basis;
  const { emptyFits, emptyAt, emptyEnd } = canvas.outlines;
  const state = snapshot?.state;
  const readOnly = !!snapshot?.readOnly;
  const starts = useMemo(() => (state && pageId && !readOnly ? firstSections(state, pageId) : []), [state, pageId, readOnly]);
  // The site's colours and type as the project has them: the theme's, with the site's own values over them.
  const look = useMemo(() => {
    const theme = state ? findSiteTheme(state) : undefined;
    return theme && state ? (siteLookVars(theme.tokens, { tokens: state.tokens.overrides }) as CSSProperties) : undefined;
  }, [state]);
  const adding = useRef(false);

  if (!emptyPage || staleFrame || !emptyFits || emptyAt === null) return null;
  // The room the page keeps for its first section, as far as the frame shows it.
  const room = Math.max(0, (Math.min(emptyEnd, frameH) - emptyAt) * z - 48);

  // From the keyboard, focus follows the section into the Inspector, to the heading it was chosen to rewrite.
  const start = async (s: FirstSection, pressed: HTMLElement | null) => {
    if (adding.current) return;
    const snap = getState().snapshot;
    const at = insertionPoint('section', null, snap);
    if (!snap || !at) return;
    adding.current = true;
    try {
      // Followed only to the section the insert itself selects: not one the author picked while it saved.
      await insertHere(
        { componentId: s.componentId },
        s.name,
        'section',
        at,
        snap,
        undefined,
        (ref) => pressed && focusHeading(ref, pressed)
      );
    } finally {
      adding.current = false;
    }
  };

  return (
    <div className="canvas-empty" style={{ top: emptyAt * z + 24, height: room, ...look }}>
      <div className="empty-slot">
        <div className="empty-card" ref={emptyCardRef} role="group" aria-labelledby="canvas-empty-title" data-testid="canvas-empty-page">
          <h3 id="canvas-empty-title">Your first section</h3>
          <p>
            {readOnly
              ? 'This page has no sections yet.'
              : starts.length
                ? 'Start from one of these layouts, each led by a heading you can rewrite. Nothing is added until you choose.'
                : writesWithAi
                  ? 'Add a section, or write it with AI. Nothing is added until you choose.'
                  : 'Add a section to start building this page.'}
          </p>
          {starts.length > 0 && (
            <ul className="empty-starts" aria-label="Layouts to start from">
              {starts.map((s) => (
                <li key={s.componentId}>
                  <button className="empty-start" onClick={(e) => void start(s, e.detail === 0 ? e.currentTarget : null)}>
                    <SectionPicture
                      parts={[{ ref: s.picture, componentId: s.componentId }]}
                      size="tile"
                      fallback={<span className="empty-start-sketch" />}
                    />
                    <span className="empty-start-name">{s.name}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="empty-actions">
            <button className="btn btn-primary" onClick={() => openInsertSearch('sections')}>
              <Plus /> {starts.length ? 'Browse all sections' : 'Add a section'}
            </button>
            {writeWithAi('btn')}
            <PasteHere className="btn" />
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * Focus the Heading field of the section just inserted, its words selected to type over, once the Inspector shows it:
 * else the Inspector's first control. Tried each frame for a second, and only while the section is still selected and
 * focus is still on the button that was pressed, or went with it when the empty page went.
 */
function focusHeading(selected: ReturnType<typeof getState>['selection'], pressed: HTMLElement) {
  if (!selected) return;
  const until = Date.now() + 1000;
  const step = () => {
    const now = getState();
    const a = document.activeElement;
    const idle = !a || a === document.body || a === pressed;
    if (now.selection !== selected || !idle) return;
    const panel = document.getElementById('dock-panel-inspect');
    const slot = panel?.querySelector<HTMLElement>('[data-field="heading"]');
    const el = (slot && fieldControl(slot)) ?? (Date.now() >= until ? firstInspectorControl(panel) : null);
    if (el) {
      el.focus();
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) el.select();
      return;
    }
    if (Date.now() < until) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}
