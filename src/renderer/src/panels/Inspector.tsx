import './Inspector.css';
import { memo, type ReactNode, useMemo, useEffect } from 'react';
import { useDocumentSnapshot } from '../lib/document-snapshot';
import { MousePointerClick } from 'lucide-react';
import { activeWorkspace } from '../lib/workspace';
import { recoverInspectorFocus } from '../lib/inspector-focus';
import { contentLanguageOf } from '../lib/content-language';
import { ContentLanguageContext } from '../lib/content-language-context';
import { effectiveTokens } from '@engine/effective-tokens';
import { selectionLock } from '../lib/locks';
import { useStore } from '../store';
import { copyGrant } from '../lib/copy-only';
import { resolveRef, definitionView, isCodePart, placedSlot, withoutSlot, refLabel, treeFor } from '@shared/model';
import { slotLabel, slotTargetHolds } from '@shared/slot-target';
import { slotChildren } from '@shared/types';
import { previewAddress, previewPlace } from '../lib/preview-place';
import { LayoutOverview, PostOverview, SitePreviewOverview, WorkspaceNote } from './inspector/post-layout';
import { ComponentPreviewOverview } from './inspector/component-preview';
import { componentPreviewShown } from '../lib/component-open';
import { CopyInspector } from './inspector/copy';
import { DefinitionNodeInspector } from './inspector/definition-node';
import { PartInspector } from './inspector/part';
import { DefinitionOverview } from './inspector/definition-overview';
import { PageSettings } from './inspector/page-settings';
import { EditLockNotice, LockNotice } from './inspector/chrome';
import { heldBy } from '../lib/element-lock';
import { CodePartInspector } from './inspector/code-part';
import { SlotInspector } from './inspector/slot';
import { InstanceInspector } from './inspector/instance';
import { PrimitiveInspector } from './inspector/primitive';
import { ImagePlaceContext, type ImagePlace } from '../components/AltWriter';
import type { ElementRef } from '@shared/types';
import { placementRequest } from '../lib/image-placement';
import { selectedEarly } from '../lib/stand-ins';
import { PostInspectorHost } from '../lib/post-inspector';
import { DraftStopsAt } from '../components/DraftStopsAt';

export const Inspector = memo(function Inspector() {
  useFocusRecovery();
  return (
    <>
      <p id="insp-announce" className="sr-only" role="status" aria-live="polite" />
      <ContentLanguageScope>
        <InspectorBody />
      </ContentLanguageScope>
      {/* The post writer's entry details (#5309), kept from the Inspector's first showing whatever it shows meanwhile. */}
      <PostInspectorHost />
    </>
  );
});

/**
 * The language of what the Inspector shows (the selection's page or header version, or the page shown), so its prose
 * fields are typed in it: Arabic copy runs right to left beside the right-to-left canvas (#2215).
 */
function ContentLanguageScope({ children }: { children: ReactNode }) {
  const state = useStore((s) => s.snapshot?.state);
  const selection = useStore((s) => s.selection);
  const pageId = useStore((s) => s.pageId);
  const everywhere = useStore((s) => !!s.definitionMode);
  const content = state ? contentLanguageOf(state, selection, pageId, everywhere) : null;
  const lang = content?.lang;
  const dir = content?.dir;
  const value = useMemo(() => (lang && dir ? { lang, dir } : null), [lang, dir]);
  return <ContentLanguageContext.Provider value={value}>{children}</ContentLanguageContext.Provider>;
}

/** Focus taken out of the Inspector with its control goes to the selection's name (lib/inspector-focus). */
function useFocusRecovery() {
  useEffect(() => {
    const panel = document.getElementById('dock-panel-inspect');
    return panel ? recoverInspectorFocus(panel) : undefined;
  }, []);
}

/**
 * Where an image field of the selection is placed, for a description written with AI (#4268): the placement in the
 * owner's tree (the outermost one when the selection is inside a component), on the page shown, nearest to the
 * selected row when a field names none.
 */
function placeFor(at: Pick<ElementRef, 'owner' | 'instancePath' | 'nodeId' | 'itemPath'>): ImagePlace {
  return {
    at: { owner: at.owner, nodeId: at.instancePath[0] ?? at.nodeId },
    request: (item) => {
      const s = useStore.getState();
      const now = s.snapshot?.state;
      return now ? placementRequest(now, at.owner, at.instancePath[0] ?? at.nodeId, item?.id ?? at.itemPath?.at(-1), s.pageId) : null;
    }
  };
}

function InspectorBody() {
  const snap = useDocumentSnapshot();
  // Text handed to a page's settings from elsewhere (an inline rename too long to save) is shown by them afresh.
  const handoff = useStore((s) => s.keptHandoff);
  const selection = useStore((s) => s.selection);
  // A slot picked in Layers as where Insert puts the next thing (#653): nothing is selected meanwhile.
  const slotTarget = useStore((s) => s.slotTarget);
  const pageId = useStore((s) => s.pageId);
  const definitionMode = useStore((s) => s.definitionMode);
  const templateMode = useStore((s) => s.templateMode);
  const workspace = useStore(activeWorkspace);
  const previewing = useStore(componentPreviewShown);
  const at = useStore(previewAddress);
  const mode = useStore((s) => s.mode);
  // Someone else in the live session editing what is selected (#4647): shown as it stands, read-only, until it is theirs
  // no longer. A page's or the shared header's and footer's element only: nothing else is claimed (lib/element-lock).
  const held = useStore(heldBy);
  // The theme catalogue, which a reload of development themes (#3781) replaces at the same project revision.
  const loadedPacks = useStore((s) => s.packs);
  // And the theme release the project uses (#5353): moving to a newer one changes the theme's defaults, not its ID.
  const tokens = useMemo(
    () => (snap ? effectiveTokens(snap.state) : []),
    [snap?.state.tokens, snap?.state.site.themeId, snap?.state.themeLock.theme, loadedPacks] // eslint-disable-line react-hooks/exhaustive-deps
  );
  if (!snap) return null;
  const st = snap.state;
  // The post writer's own details are drawn beside this, into PostInspectorHost (#5309): nothing else shows.
  if (workspace === 'write') return null;
  // The SEO view and Site settings cover the canvas and edit what they show themselves: nothing here is theirs, nor the
  // page or selection under them (#700, #2894). The dock steps aside for them (#2899); shown anyway, it says so in a line.
  if (workspace === 'seo' || workspace === 'site') return <WorkspaceNote workspace={workspace} />;
  // A post previewed is on the canvas: the post, or where a visitor went on to, never the page under it.
  if (workspace) return <PostOverview state={st} />;
  // A theme component shown over the canvas from the Components tab (#5236): that component, read-only, never the page
  // or selection under it, which nothing here may change while it is out of sight.
  if (previewing) return <ComponentPreviewOverview state={st} />;
  // A listing has no page document. Never offer the title, address or layers of the page that Edit will return to.
  if (at !== null && (mode === 'preview' || !selection)) return <SitePreviewOverview state={st} place={previewPlace(st, at)} />;
  // A live session's copy editor (#1318) is shown only what it can change: the words and pictures of what is selected.
  const grant = copyGrant(snap);
  if (grant)
    return (
      <CopyInspector
        key={`${snap.workspaceKey}:${selection ? JSON.stringify(selection) : `page:${pageId}`}`}
        state={st}
        grant={grant}
        selection={selection}
        pageId={pageId}
        reason={snap.readOnly!.reason}
      />
    );
  const editingDef = definitionMode ? st.components[definitionMode.definitionId] : undefined;
  // While editing a component everywhere, every route (canvas, Layers, nothing selected) shows that component.
  const throughPlacement =
    !!selection &&
    selection.instancePath.length > 0 &&
    (() => {
      const inst = resolveRef(st, { owner: selection.owner, instancePath: [], nodeId: selection.instancePath[0] }).node;
      return inst?.kind === 'instance' && inst.definitionId === editingDef?.id;
    })();
  if (editingDef && (!selection || (selection.owner.kind === 'component' && selection.owner.id === editingDef.id) || !throughPlacement)) {
    // Outside picks (another section) show the overview: the mode edits this component only. A part of a component
    // placed in the design (its row in Layers) shows that part, as this design sets it.
    const view = definitionView(st, editingDef.id, selection);
    return (
      <div className="panel-body insp" key={selection ? JSON.stringify(selection) : `def-overview:${editingDef.id}`}>
        <ImagePlaceContext.Provider
          value={
            view.kind === 'nested-part'
              ? placeFor(selection!)
              : placeFor({
                  owner: { kind: 'component', id: editingDef.id },
                  instancePath: [],
                  nodeId: view.kind === 'node' ? view.node.id : ''
                })
          }
        >
          <DraftStopsAt state={st} place={{ owner: { kind: 'component', id: editingDef.id }, instancePath: [], nodeId: '' }}>
            {view.kind === 'node' ? (
              <DefinitionNodeInspector state={st} def={editingDef} node={view.node} tokens={tokens} />
            ) : view.kind === 'nested-part' ? (
              <PartInspector state={st} selection={selection!} tokens={tokens} everywhere={editingDef} />
            ) : (
              <DefinitionOverview state={st} def={editingDef} />
            )}
          </DraftStopsAt>
        </ImagePlaceContext.Provider>
      </div>
    );
  }
  // A slot picked in Layers for Insert: where the next thing goes, rather than the page under it (#6066).
  if (!selection && slotTarget && slotTargetHolds(st, slotTarget)) {
    const placement: ElementRef = { owner: slotTarget.owner, instancePath: [], nodeId: slotTarget.parentId };
    const n = treeFor(st, slotTarget.owner)?.nodes[slotTarget.parentId];
    const def = n?.kind === 'instance' ? st.components[n.definitionId] : undefined;
    return (
      <div className="panel-body insp" key={`slot:${JSON.stringify(slotTarget)}`}>
        <SlotInspector
          target
          label={slotLabel(st, slotTarget)}
          description={def?.slots?.[slotTarget.slot]?.description}
          placement={placement}
          placementName={refLabel(st, placement)}
          count={n?.kind === 'instance' ? slotChildren(n, slotTarget.slot).length : undefined}
        />
      </div>
    );
  }
  // A collection's layout with nothing selected: what it is, the entry it is shown on, and the way back.
  if (!selection && templateMode && st.collections[templateMode.collectionId])
    return (
      <div className="panel-body insp" key={`layout:${templateMode.collectionId}`}>
        <LayoutOverview
          state={st}
          collectionId={templateMode.collectionId}
          entryId={templateMode.entryId}
          archive={!!templateMode.archive}
        />
      </div>
    );
  // Keyed by page: fields being typed in belong to their page, never to the one shown after it.
  if (!selection) return pageId ? <PageSettings key={`${pageId}:${handoff}`} page={st.pages[pageId]} state={st} /> : null;
  const r = resolveRef(st, selection);
  // A part a code component's author marked: the code has no nodes, so the part is named by its contract alone.
  // Locked, or inside a locked section (#2404): what it is shows, unchangeable, under the way to unlock it (once nobody
  // else in the live session edits it: unlocking is an edit too).
  const lock = selectionLock(st, selection);
  const blocked = !!lock || !!held;
  if (!r.node && isCodePart(st, selection))
    return (
      <div className="panel-body insp" key={JSON.stringify(selection)}>
        {held ? <EditLockNotice holder={held} /> : lock && <LockNotice state={st} selection={selection} lock={lock} />}
        <div className={blocked ? 'insp-locked' : 'insp-open'} inert={blocked || undefined}>
          <ImagePlaceContext.Provider value={blocked ? null : placeFor(selection)}>
            <DraftStopsAt state={st} place={selection}>
              <CodePartInspector state={st} selection={selection} tokens={tokens} />
            </DraftStopsAt>
          </ImagePlaceContext.Provider>
        </div>
      </div>
    );
  // Selected as the canvas shows it, before its save lands (lib/stand-ins): its fields show once the project has it.
  if (!r.node && selectedEarly(selection)) return <div className="panel-body insp" />;
  if (!r.node)
    return (
      <div className="empty-insp">
        <MousePointerClick />
        <span>The selected element no longer exists.</span>
      </div>
    );
  // A slot picked on the canvas by its empty box: what it is for, and its placement a click away (#652).
  const slot = placedSlot(st, selection);
  if (slot)
    return (
      <div className="panel-body insp" key={JSON.stringify(selection)}>
        <SlotInspector
          label={slot.label}
          description={slot.def.slots?.[slot.slot]?.description}
          placement={withoutSlot(selection)}
          placementName={refLabel(st, withoutSlot(selection))}
        />
      </div>
    );
  // Deeper inside the placement being edited (a component nested in it): stay in the design's own view.
  if (editingDef && throughPlacement && selection.instancePath.length > 1)
    return (
      <div className="panel-body insp" key={JSON.stringify(selection)}>
        <DefinitionOverview state={st} def={editingDef} nested />
      </div>
    );
  return (
    <div className="panel-body insp" key={JSON.stringify(selection)}>
      {held ? <EditLockNotice holder={held} /> : lock && <LockNotice state={st} selection={selection} lock={lock} />}
      <ImagePlaceContext.Provider value={blocked ? null : placeFor(selection)}>
        {/* Edit everywhere, reached through a placement, edits the design: every placement of it counts. */}
        <DraftStopsAt
          state={st}
          place={
            definitionMode && selection.instancePath.length === 1 && r.def?.id === definitionMode.definitionId
              ? { owner: { kind: 'component', id: r.def.id }, instancePath: [], nodeId: '' }
              : selection
          }
        >
          <div className={blocked ? 'insp-locked' : 'insp-open'} inert={blocked || undefined}>
            {definitionMode && selection.instancePath.length === 1 && r.def?.id === definitionMode.definitionId ? (
              <DefinitionNodeInspector state={st} def={r.def} node={r.node} tokens={tokens} />
            ) : !selection.instancePath.length && r.node.kind === 'instance' ? (
              <InstanceInspector state={st} owner={selection.owner} node={r.node} tokens={tokens} selection={selection} />
            ) : selection.instancePath.length ? (
              <PartInspector state={st} selection={selection} tokens={tokens} />
            ) : (
              <PrimitiveInspector state={st} owner={selection.owner} node={r.node} tokens={tokens} selection={selection} />
            )}
          </div>
        </DraftStopsAt>
      </ImagePlaceContext.Provider>
    </div>
  );
}
