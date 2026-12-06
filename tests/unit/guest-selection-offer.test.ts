// What the selection's controls offer a guest in another computer's live session (#2778): Edit with AI only to a
// collaborator (in its menus, only one the host allows AI editing), changes to the page's structure only to a
// collaborator, and nothing typed on the page by a viewer. Over this computer's own project, everything, read-only or
// not. The canvas's element menu is put together from these.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ElementRef } from '@shared/types';
import type { ProjectSnapshot } from '@shared/api';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';

vi.stubGlobal('window', { builder: { project: { saveLocalState: async () => undefined }, platform: 'darwin' } });

const load = (path: string) => import(/* @vite-ignore */ path);
type Offer = (s: unknown) => boolean;
let session: { aiChatOffered: Offer; structureOffered: Offer; editWithAiOffered: Offer; aiChatUnavailable: (s: unknown) => string | null };
let actions: { canInlineEdit: (ref: ElementRef) => boolean };
type Item = { label?: string; heading?: string; separator?: boolean };
let menus: { elementMenu: (offer: { ai: boolean; structure: boolean }, parts: Record<string, Item | Item[]>) => Item[] };
let store: { getState: () => unknown; setState: (p: Record<string, unknown>) => void };

const starter = createStarterState('business', 'Acme', false);
const home = starter.site.homePageId;
const owner = { kind: 'page' as const, id: home };
// A heading of the page's own, in a section of its own: words the author types on the page.
const state = applyOperations(starter, [
  { type: 'node.insert', newNodeId: 'n_section', owner, componentId: 'layout.section' },
  { type: 'node.insert', newNodeId: 'n_heading', owner, parentId: 'n_section', slot: 'content', primitive: 'heading', text: 'Visit us' }
] as EditOperation[]).state;
const textId = state.pages[home].nodes.n_heading?.kind === 'text' ? 'n_heading' : undefined;
const textRef: ElementRef = { owner, instancePath: [], nodeId: 'n_heading' };

type Role = 'viewer' | 'copy-editor' | 'collaborator';
const COPY_ONLY = (paused: boolean) => ({ reason: 'Copy only', canUnlock: false, copyOnly: { props: {}, paused } });

/** The editor as it shows the host's project to a guest holding `role`, or this computer's own project. */
function shown(role: Role | null, { readOnly = null as unknown, ai = false } = {}) {
  const remote = role
    ? { phase: 'admitted', joinId: 'join-1', role, projectName: 'Acme', participants: [] }
    : { phase: 'idle', ended: null };
  const remoteAi =
    role === 'collaborator' ? { joinId: 'join-1', access: { allowed: ai, turnsLeft: null }, turns: [], activeRunId: null } : null;
  store.setState({
    remote,
    remoteAi,
    snapshot: { state, revision: 1, workspaceKey: role ? 'remote:join-1' : 'w1', readOnly } as unknown as ProjectSnapshot
  });
  return store.getState();
}

beforeEach(async () => {
  vi.resetModules();
  session = await load('../../src/renderer/src/lib/remote-session');
  actions = await load('../../src/renderer/src/lib/actions');
  menus = await load('../../src/renderer/src/lib/element-menu');
  store = await load('../../src/renderer/src/store');
});

describe('the selection’s controls for a live session’s guest (#2778)', () => {
  it.each([
    ['this computer’s project', null, {}, { chat: true, ai: true, structure: true }],
    [
      'this computer’s project, read-only',
      null,
      { readOnly: { reason: 'Read-only', canUnlock: true } },
      { chat: true, ai: true, structure: true }
    ],
    ['a viewer', 'viewer', { readOnly: { reason: 'Viewing', canUnlock: false } }, { chat: false, ai: false, structure: false }],
    ['a copy editor', 'copy-editor', { readOnly: COPY_ONLY(false) }, { chat: false, ai: false, structure: false }],
    ['a copy editor whose editing is paused', 'copy-editor', { readOnly: COPY_ONLY(true) }, { chat: false, ai: false, structure: false }],
    ['a collaborator the host allows AI', 'collaborator', { ai: true }, { chat: true, ai: true, structure: true }],
    ['a collaborator the host allows no AI', 'collaborator', { ai: false }, { chat: true, ai: false, structure: true }],
    [
      'a collaborator whose editing is paused',
      'collaborator',
      { ai: true, readOnly: { reason: 'The host is reconnecting', canUnlock: false } },
      { chat: true, ai: true, structure: true }
    ]
  ] as const)('offers %s what its role uses', (_who, role, opts, want) => {
    const s = shown(role, opts);
    expect({ chat: session.aiChatOffered(s), ai: session.editWithAiOffered(s), structure: session.structureOffered(s) }).toEqual(want);
    expect(session.aiChatUnavailable(s) === null).toBe(want.chat);
  });

  it('says which role has no AI', () => {
    expect(session.aiChatUnavailable(shown('copy-editor', { readOnly: COPY_ONLY(false) }))).toMatch(/copy editor’s role/);
    expect(session.aiChatUnavailable(shown('viewer', { readOnly: { reason: 'Viewing', canUnlock: false } }))).toMatch(/viewer’s role/);
  });

  it('lets a viewer type nothing on the page, where a collaborator and this computer’s author can', () => {
    expect(textId).toBeTruthy();
    shown(null);
    expect(actions.canInlineEdit(textRef)).toBe(true);
    shown('collaborator', { ai: true });
    expect(actions.canInlineEdit(textRef)).toBe(true);
    shown('viewer', { readOnly: { reason: 'Viewing', canUnlock: false } });
    expect(actions.canInlineEdit(textRef)).toBe(false);
  });

  describe('the canvas’s element menu', () => {
    const parts = () => ({
      heading: { heading: 'Hero' },
      editText: [{ label: 'Edit text' }],
      selectParent: [{ label: 'Select Cards' }],
      inspect: { label: 'Inspect' },
      ask: { label: 'Edit with AI…' },
      style: [{ label: 'Copy style' }, { label: 'Paste style' }],
      structure: [
        { separator: true },
        { label: 'Move up' },
        { label: 'Move down' },
        { label: 'Duplicate' },
        { separator: true },
        { label: 'Delete' }
      ],
      lock: [{ separator: true }, { label: 'Lock Hero' }]
    });
    const labels = (items: Item[]) => items.map((i) => i.label ?? i.heading ?? '—');

    it('offers everything where the AI and the structure are offered', () => {
      expect(labels(menus.elementMenu({ ai: true, structure: true }, parts()))).toEqual([
        'Hero',
        'Edit text',
        'Select Cards',
        'Inspect',
        'Edit with AI…',
        '—',
        'Copy style',
        'Paste style',
        '—',
        'Move up',
        'Move down',
        'Duplicate',
        '—',
        'Delete',
        '—',
        'Lock Hero'
      ]);
    });

    it('offers a viewer or copy editor its name, Edit text, its parent and Inspect alone', () => {
      expect(labels(menus.elementMenu({ ai: false, structure: false }, { ...parts(), lock: [] }))).toEqual([
        'Hero',
        'Edit text',
        'Select Cards',
        'Inspect'
      ]);
    });

    it('leaves out Edit with AI for a collaborator the host allows no AI, and keeps the structure', () => {
      const out = labels(menus.elementMenu({ ai: false, structure: true }, parts()));
      expect(out).not.toContain('Edit with AI…');
      expect(out).toEqual(expect.arrayContaining(['Move up', 'Duplicate', 'Delete', 'Copy style']));
    });
  });
});
