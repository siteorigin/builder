/**
 * Content mode (#2403) in the editor: the project's own setting, never a live session guest's, and while it is on no
 * element of a page is offered to move, duplicate or remove (structuralTarget, which the canvas, Layers and the
 * Inspector all ask).
 */
import { describe, expect, it, vi } from 'vitest';
import type { ElementRef, InstanceNode, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';

// The editor's actions read the store, which reads the preload's API; loaded untyped, as other tests load them, so
// the node project's type check never takes in the renderer's own files.
vi.stubGlobal('window', { builder: {} });
const load = (path: string) => import(/* @vite-ignore */ path);
const { structuralTarget } = (await load('../../src/renderer/src/lib/actions')) as {
  structuralTarget: (ref: ElementRef | null, opts?: { state?: ProjectState }) => ElementRef | null;
};
const { setState } = (await load('../../src/renderer/src/store')) as { setState: (s: Record<string, unknown>) => void };
const { contentMode } = (await load('../../src/renderer/src/lib/content-mode')) as {
  contentMode: (snap: { state: ProjectState; workspaceKey: string } | null) => boolean;
};

const start = createStarterState('business', 'Handoff', false);
const handedOff: ProjectState = { ...start, manifest: { ...start.manifest, editingMode: 'content' } };
const home = start.pages[start.site.homePageId];
const section = Object.values(home.nodes).find(
  (n): n is InstanceNode => n.kind === 'instance' && n.definitionId === 'foundation.cta.banner'
)!;
const ref: ElementRef = { owner: { kind: 'page', id: home.id }, instancePath: [], nodeId: section.id };

describe('Content mode in the editor', () => {
  it('is the local project’s own setting', () => {
    expect(contentMode({ state: handedOff, workspaceKey: '/Users/ana/Sites/handoff#1' })).toBe(true);
    expect(contentMode({ state: start, workspaceKey: '/Users/ana/Sites/handoff#1' })).toBe(false);
    // A guest's editor follows the role the host gave it, never the host's own setting.
    expect(contentMode({ state: handedOff, workspaceKey: 'remote:join-1' })).toBe(false);
    expect(contentMode(null)).toBe(false);
  });

  it('offers no section to move, duplicate or remove while it is on', () => {
    setState({ snapshot: { state: start, workspaceKey: '/Users/ana/Sites/handoff#1' } });
    expect(structuralTarget(ref, { state: start })).toMatchObject({ nodeId: section.id });
    setState({ snapshot: { state: handedOff, workspaceKey: '/Users/ana/Sites/handoff#1' } });
    expect(structuralTarget(ref, { state: handedOff })).toBeNull();
  });
});
