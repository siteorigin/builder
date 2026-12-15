import { activeWorkspace } from '../../lib/workspace';
import { useStore } from '../../store';
import { hasDarkPalette } from '@shared/color-scheme';
import { shownView } from '@shared/template-view';
import { useEditorDirection } from '../../lib/i18n';

/**
 * What the canvas shows and how the editor is set: the project, the page or layout open, the selection, the way of
 * editing.
 */
export function useCanvasSite() {
  const editorDir = useEditorDirection();
  const runtime = useStore((s) => s.runtime);
  const snapshot = useStore((s) => s.snapshot);
  const pageId = useStore((s) => s.pageId);
  const templateMode = useStore((s) => s.templateMode);
  const viewport = useStore((s) => s.viewport);
  // On a site with a dark palette, the canvas can show either palette whatever this computer's setting: the frame's
  // own color scheme is what the page's prefers-color-scheme reads (see styles.css), never the editor's Appearance.
  const frameScheme = useStore((s) =>
    s.previewScheme !== 'system' && hasDarkPalette(s.snapshot?.state.tokens) ? s.previewScheme : undefined
  );
  // The page as a visitor who asks for reduced motion sees it (#3491), which the pictures kept of it never are.
  const reducedMotion = useStore((s) => s.previewReducedMotion);
  const zoomSetting = useStore((s) => s.zoom);
  const mode = useStore((s) => s.mode);
  // An entry previewed in the site (#578): leaving the preview goes back to its writer, with the Posts panel.
  const entryPreview = useStore((s) => activeWorkspace(s) === 'preview');
  const selection = useStore((s) => s.selection);
  const revealedItem = useStore((s) => s.revealedItem);
  const typedText = useStore((s) => s.typedText);
  const inspectorShown = useStore((s) => s.dockOpen && s.rightTab === 'inspect');
  const devMode = useStore((s) => !!s.settings?.developerMode);
  const definitionMode = useStore((s) => s.definitionMode);
  // The theme catalogue, which a reload of development themes (#3781) replaces at the same project revision.
  const loadedPacks = useStore((s) => s.packs);
  // While Site styles is open, edits are site-wide; the element selection steps back.
  const stylesOpen = useStore((s) => s.rightTab === 'styles' && s.dockOpen);
  const styleScope = useStore((s) => s.styleScope);
  const styleState = useStore((s) => s.styleState);
  const styleStatePart = useStore((s) => s.styleStatePart);
  const frameReady = useStore((s) => s.frameReady);
  const workspaceKey = useStore((s) => s.snapshot?.workspaceKey);
  const layerSet = useStore((s) => s.layerSet);
  const url = runtime.state === 'ready' ? runtime.url : null;
  const origin = url ? new URL(url).origin : null;
  const state = snapshot?.state;
  const page = state && pageId ? state.pages[pageId] : null;
  // What the frame shows: the page, or a collection's layout on one of its entries (lib/template-view).
  const view = state ? shownView(state, pageId, templateMode) : null;
  // A layout with no entry to show it on keeps the page behind it, under its note, so the frame is there for what comes next.
  const initialRoute = view?.route ?? page?.route;
  const studioView = useStore((s) => (s.definitionMode?.studio ? s.definitionMode : null));

  return {
    editorDir,
    runtime,
    snapshot,
    pageId,
    templateMode,
    viewport,
    frameScheme,
    reducedMotion,
    zoomSetting,
    mode,
    entryPreview,
    selection,
    revealedItem,
    typedText,
    inspectorShown,
    devMode,
    definitionMode,
    loadedPacks,
    stylesOpen,
    styleScope,
    styleState,
    styleStatePart,
    frameReady,
    workspaceKey,
    layerSet,
    url,
    origin,
    state,
    page,
    view,
    initialRoute,
    studioView
  };
}

export type CanvasSite = ReturnType<typeof useCanvasSite>;
