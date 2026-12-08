// The right rail's rules (#2965): which buttons it offers, which it presses, and what pressing each asks for. The
// pressed buttons are what the window shows: a view a role or Content mode took away shows as the Inspector, and an AI
// column a guest's role never has is never pressed.
import { beforeAll, describe, expect, it, vi } from 'vitest';

vi.stubGlobal('window', { builder: { project: { saveLocalState: async () => undefined }, platform: 'darwin' } });

type Id = 'ai' | 'inspect' | 'styles';
type Rail = {
  rightRailIds: (s: unknown) => Id[];
  rightRailPressed: (s: unknown, id: Id) => boolean;
  rightRailPress: (s: unknown, id: Id) => unknown;
  shownDockView: (s: unknown) => string | null;
  aiShown: (s: unknown) => boolean;
  canvasPickPanel: (s: { aiOpen: boolean; rightTab: string }) => unknown;
  pickOpensDock: (s: { aiOpen: boolean; dockOpen: boolean; dockAwaitsPick: boolean }) => boolean;
  clickPickPanel: (s: { aiOpen: boolean; dockOpen: boolean; dockAwaitsPick: boolean; rightTab: string }, onText?: boolean) => unknown;
  placedPanel: (s: { aiOpen: boolean; dockOpen: boolean; dockAwaitsPick: boolean }) => unknown;
  inspectUnlessAi: (s: unknown) => unknown;
  doubleClickPanel: (s: unknown) => unknown;
  aiAimedAtSelection: (s: unknown) => boolean;
};
const load = (path: string) => import(/* @vite-ignore */ path);
let rail: Rail;
beforeAll(async () => {
  rail = await load('../../src/renderer/src/lib/right-rail');
});

const remote = (role: string) => ({ phase: 'admitted', joinId: 'j1', role, projectName: 'Acme', participants: [] });
/** A state as the rail reads it: this computer's project, or a guest's in a live session, open in Content mode or not. */
function at(o: { role?: string; content?: boolean; dockOpen?: boolean; rightTab?: string; aiOpen?: boolean } = {}) {
  return {
    remote: o.role ? remote(o.role) : { phase: 'idle', ended: null },
    snapshot: { workspaceKey: o.role ? 'remote:j1' : 'w1', state: { manifest: { editingMode: o.content ? 'content' : 'design' } } },
    dockOpen: o.dockOpen ?? true,
    rightTab: o.rightTab ?? 'inspect',
    aiOpen: o.aiOpen ?? false
  };
}
const pressed = (s: unknown) => rail.rightRailIds(s).filter((id) => rail.rightRailPressed(s, id));

describe('the right rail’s buttons', () => {
  it.each([
    ['this computer’s project', {}, ['ai', 'inspect', 'styles']],
    ['Content mode, without Site styles', { content: true }, ['ai', 'inspect']],
    ['a collaborator', { role: 'collaborator' }, ['ai', 'inspect', 'styles']],
    ['a viewer, without the AI', { role: 'viewer' }, ['inspect', 'styles']],
    ['a copy editor, with the Inspector alone', { role: 'copy-editor' }, ['inspect']]
  ] as const)('are what %s opens today', (_who, o, ids) => {
    expect(rail.rightRailIds(at(o))).toEqual(ids);
  });

  it('never leave Site styles out of a guest’s rail for the host’s Content mode', () => {
    // Content mode is the host's own lock on their design; a viewer's Site styles are read-only either way.
    expect(rail.rightRailIds(at({ role: 'viewer', content: true }))).toEqual(['inspect', 'styles']);
  });
});

describe('the right rail’s pressed buttons', () => {
  it('press the one panel the right side shows, and nothing while it is hidden (#3008)', () => {
    expect(pressed(at())).toEqual(['inspect']);
    expect(pressed(at({ rightTab: 'styles' }))).toEqual(['styles']);
    // Never two at once, whatever the state says: the AI is the one drawn.
    expect(pressed(at({ aiOpen: true }))).toEqual(['ai']);
    expect(pressed(at({ aiOpen: true, dockOpen: false }))).toEqual(['ai']);
    expect(pressed(at({ dockOpen: false, rightTab: 'styles' }))).toEqual([]);
  });

  it('press the Inspector where Site styles is remembered but not offered, as the editor puts it back to', () => {
    expect(rail.shownDockView(at({ content: true, rightTab: 'styles' }))).toBe('inspect');
    expect(pressed(at({ content: true, rightTab: 'styles' }))).toEqual(['inspect']);
    expect(pressed(at({ role: 'copy-editor', rightTab: 'styles' }))).toEqual(['inspect']);
  });

  it('never press an AI a guest’s role does not have, however it was asked for', () => {
    for (const role of ['viewer', 'copy-editor']) {
      expect(rail.aiShown(at({ role, aiOpen: true }))).toBe(false);
      expect(rail.rightRailPressed(at({ role, aiOpen: true }), 'ai')).toBe(false);
    }
    expect(rail.aiShown(at({ role: 'collaborator', aiOpen: true }))).toBe(true);
  });
});

describe('pressing a right rail button', () => {
  it('shows a hidden view on the right panel, and hides the shown one, keeping its view', () => {
    expect(rail.rightRailPress(at({ dockOpen: false }), 'inspect')).toEqual({ rightTab: 'inspect', dockOpen: true });
    expect(rail.rightRailPress(at({ dockOpen: false, rightTab: 'styles' }), 'inspect')).toEqual({ rightTab: 'inspect', dockOpen: true });
    expect(rail.rightRailPress(at(), 'inspect')).toEqual({ dockOpen: false });
    expect(rail.rightRailPress(at({ rightTab: 'styles' }), 'styles')).toEqual({ dockOpen: false });
  });

  it('switches the right panel from one view to the other, Site styles by name so its own rules apply', () => {
    expect(rail.rightRailPress(at(), 'styles')).toBe('styles');
    expect(rail.rightRailPress(at({ dockOpen: false }), 'styles')).toBe('styles');
    expect(rail.rightRailPress(at({ rightTab: 'styles' }), 'inspect')).toEqual({ rightTab: 'inspect', dockOpen: true });
  });

  it('shows and hides the AI column, the store putting the right panel away for it', () => {
    expect(rail.rightRailPress(at(), 'ai')).toEqual({ aiOpen: true });
    expect(rail.rightRailPress(at({ aiOpen: true }), 'ai')).toEqual({ aiOpen: false });
    expect(rail.rightRailPress(at({ role: 'collaborator', aiOpen: true }), 'ai')).toEqual({ aiOpen: false });
  });

  it('brings a remembered right panel view forward over a showing AI, never hiding it (#3008)', () => {
    expect(rail.rightRailPress(at({ aiOpen: true }), 'inspect')).toEqual({ rightTab: 'inspect', dockOpen: true });
    expect(rail.rightRailPress(at({ aiOpen: true, rightTab: 'styles' }), 'styles')).toBe('styles');
  });

  it('leaves the AI column showing for a canvas pick, and a hidden right side hidden, Site styles giving way to the Inspector (#3357)', () => {
    // The AI stays, retargeted; the right panel comes back on the Inspector, as it does for a hidden right side.
    expect(rail.canvasPickPanel({ aiOpen: true, rightTab: 'styles' })).toEqual({ rightTab: 'inspect' });
    expect(rail.canvasPickPanel({ aiOpen: true, rightTab: 'inspect' })).toBeNull();
    expect(rail.canvasPickPanel({ aiOpen: false, rightTab: 'styles' })).toEqual({ rightTab: 'inspect' });
    expect(rail.canvasPickPanel({ aiOpen: false, rightTab: 'inspect' })).toBeNull();
  });

  it('brings a right panel the project opened without forward for the first pick, and only while it still waits (#3765)', () => {
    expect(rail.pickOpensDock({ aiOpen: false, dockOpen: false, dockAwaitsPick: true })).toBe(true);
    // Hidden by the author, or never waiting: a pick leaves it hidden (#3357).
    expect(rail.pickOpensDock({ aiOpen: false, dockOpen: false, dockAwaitsPick: false })).toBe(false);
    // Showing already, or the AI column holding the right side.
    expect(rail.pickOpensDock({ aiOpen: false, dockOpen: true, dockAwaitsPick: true })).toBe(false);
    expect(rail.pickOpensDock({ aiOpen: true, dockOpen: false, dockAwaitsPick: true })).toBe(false);
    // A double-click with nothing to type into brings it forward too, on the Inspector.
    expect(rail.doubleClickPanel({ ...at({ dockOpen: false }), dockAwaitsPick: true })).toEqual({ rightTab: 'inspect', dockOpen: true });
    expect(rail.doubleClickPanel({ ...at({ dockOpen: false }), dockAwaitsPick: false })).toEqual({ rightTab: 'inspect' });
    // Showing already, the double-click asks only for the Inspector.
    expect(rail.doubleClickPanel({ ...at({ dockOpen: true, rightTab: 'styles' }), dockAwaitsPick: true })).toEqual({ rightTab: 'inspect' });
    // A click on the page or on an element's name brings it forward on the Inspector, whatever view it was left on.
    expect(rail.clickPickPanel({ aiOpen: false, dockOpen: false, dockAwaitsPick: true, rightTab: 'styles' })).toEqual({
      rightTab: 'inspect',
      dockOpen: true
    });
    expect(rail.clickPickPanel({ aiOpen: false, dockOpen: false, dockAwaitsPick: true, rightTab: 'inspect' })).toEqual({
      rightTab: 'inspect',
      dockOpen: true
    });
    // Not waiting, it is canvasPickPanel's answer (#3357).
    expect(rail.clickPickPanel({ aiOpen: false, dockOpen: false, dockAwaitsPick: false, rightTab: 'inspect' })).toBeNull();
    expect(rail.clickPickPanel({ aiOpen: true, dockOpen: false, dockAwaitsPick: true, rightTab: 'styles' })).toEqual({
      rightTab: 'inspect'
    });
    // #4994: a click on text the author can type into leaves it waiting, the page keeping its scale while they edit the
    // words; Site styles still gives way to the Inspector as the view it comes back on.
    expect(rail.clickPickPanel({ aiOpen: false, dockOpen: false, dockAwaitsPick: true, rightTab: 'inspect' }, true)).toBeNull();
    expect(rail.clickPickPanel({ aiOpen: false, dockOpen: false, dockAwaitsPick: true, rightTab: 'styles' }, true)).toEqual({
      rightTab: 'inspect'
    });
    // What the author places (an insert, a paste) is the first pick too; otherwise it only asks for the Inspector.
    expect(rail.placedPanel({ aiOpen: false, dockOpen: false, dockAwaitsPick: true })).toEqual({ rightTab: 'inspect', dockOpen: true });
    expect(rail.placedPanel({ aiOpen: false, dockOpen: false, dockAwaitsPick: false })).toEqual({ rightTab: 'inspect' });
    expect(rail.placedPanel({ aiOpen: true, dockOpen: false, dockAwaitsPick: true })).toEqual({ rightTab: 'inspect' });
    // A right-click's menu is never moved: canvasPickPanel, which it uses, never brings the panel forward.
    expect(rail.canvasPickPanel({ aiOpen: false, rightTab: 'inspect', dockOpen: false, dockAwaitsPick: true } as never)).toBeNull();
  });

  it('brings the Inspector forward for an Outline row or a placed image, except over a showing AI (#3357)', () => {
    expect(rail.inspectUnlessAi(at({ aiOpen: true, dockOpen: false }))).toEqual({});
    expect(rail.inspectUnlessAi(at({ aiOpen: true, dockOpen: false, rightTab: 'styles' }))).toEqual({ rightTab: 'inspect' });
    expect(rail.inspectUnlessAi(at({ dockOpen: true, rightTab: 'styles' }))).toEqual({ rightTab: 'inspect', dockOpen: true });
    expect(rail.inspectUnlessAi(at({ dockOpen: false }))).toEqual({ rightTab: 'inspect', dockOpen: true });
    // A guest with no AI view has nothing showing there: the Inspector comes forward.
    expect(rail.inspectUnlessAi(at({ role: 'viewer', aiOpen: true, dockOpen: false }))).toEqual({ rightTab: 'inspect', dockOpen: true });
  });

  it('brings the Inspector forward for a double-click over a showing AI, and leaves a hidden right side hidden (#3357)', () => {
    expect(rail.doubleClickPanel(at({ aiOpen: true, dockOpen: false, rightTab: 'styles' }))).toEqual({
      rightTab: 'inspect',
      dockOpen: true
    });
    expect(rail.doubleClickPanel(at({ dockOpen: true, rightTab: 'styles' }))).toEqual({ rightTab: 'inspect' });
    expect(rail.doubleClickPanel(at({ dockOpen: false }))).toEqual({ rightTab: 'inspect' });
    // A guest with no AI view has no AI showing to give way.
    expect(rail.doubleClickPanel(at({ role: 'viewer', aiOpen: true, dockOpen: false }))).toEqual({ rightTab: 'inspect' });
  });

  it('counts the AI as aimed at the selection only while it shows, editing what is selected, on this computer (#3357)', () => {
    const ref = { owner: { kind: 'page', id: 'p1' }, instancePath: [], nodeId: 'n1' };
    const aimed = (
      o: Parameters<typeof at>[0] & { selection?: unknown; chatMode?: string; scope?: string; setAside?: string; targetSite?: string } = {}
    ) =>
      rail.aiAimedAtSelection({
        ...at({ aiOpen: true, dockOpen: false, ...o }),
        selection: 'selection' in o ? o.selection : ref,
        chatMode: o.chatMode ?? 'edit',
        chatContextEnabled: { page: true, scope: o.scope ?? 'selection' },
        conversation: { id: 'c1', messages: [] },
        chatSetAside: o.setAside ? { [o.setAside]: 'page:p1|n1' } : {},
        chatTargetSite: o.targetSite ?? null
      });
    expect(aimed()).toBe(true);
    expect(aimed({ aiOpen: false, dockOpen: true })).toBe(false);
    expect(aimed({ scope: 'page' })).toBe(false);
    expect(aimed({ chatMode: 'ask' })).toBe(false);
    expect(aimed({ scope: 'site' })).toBe(false);
    expect(aimed({ selection: null })).toBe(false);
    // Widened to the whole site: the selection set aside by this conversation's allowing it (#2787), or a design open
    // (#1961). Another conversation's setting aside is not this one's.
    expect(aimed({ setAside: 'c1' })).toBe(false);
    expect(aimed({ setAside: 'c2' })).toBe(true);
    expect(aimed({ targetSite: 'component:d1' })).toBe(false);
    // A guest's AI keeps its own target: Edit with AI stays on offer.
    expect(aimed({ role: 'collaborator' })).toBe(false);
  });

  it('hides the right panel from the Inspector’s button where Site styles is remembered but not offered, as the Inspector is what shows', () => {
    expect(rail.rightRailPress(at({ content: true, rightTab: 'styles' }), 'inspect')).toEqual({ dockOpen: false });
    expect(rail.rightRailPress(at({ role: 'copy-editor', rightTab: 'styles' }), 'inspect')).toEqual({ dockOpen: false });
  });

  it('never presses a button the opening does not offer, whatever the state asks for', () => {
    expect(rail.rightRailPressed(at({ content: true, rightTab: 'styles' }), 'styles')).toBe(false);
    expect(rail.rightRailPressed(at({ role: 'copy-editor', rightTab: 'styles' }), 'styles')).toBe(false);
    for (const role of ['viewer', 'copy-editor']) expect(rail.rightRailPressed(at({ role, aiOpen: true }), 'ai')).toBe(false);
  });

  it('asks for nothing from a button the opening does not offer', () => {
    expect(rail.rightRailPress(at({ content: true }), 'styles')).toBeNull();
    expect(rail.rightRailPress(at({ role: 'viewer' }), 'ai')).toBeNull();
    expect(rail.rightRailPress(at({ role: 'copy-editor' }), 'styles')).toBeNull();
    expect(rail.rightRailPress(at({ role: 'copy-editor' }), 'ai')).toBeNull();
  });
});
