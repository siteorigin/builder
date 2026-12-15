import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ElementRef, InstanceNode, OwnerRef } from '@shared/types';
import type { ComponentCopy } from '@shared/api';
import type { ProjectSnapshot, SavedInsertPlace } from '@shared/api';
import { createStarterState } from '@catalogue/starters';
import { getTheme, listThemes } from '@catalogue/index';
import { ProjectSession } from '../../src/main/project/session';
import { AppClipboard, componentCopy } from '../../src/main/app-clipboard';

// Copy component, and Paste a fresh placement of it (#3467): the editor's own clipboard module and menus, run against
// a real project session and the app's clipboard behind a stand-in for the preload bridge, which takes each Copy as the
// main process does (main/app/ipc/editing.ts project:copy and project:copyComponent).
let session: ProjectSession;
let opening = 'opening#component-clipboard';
const dir = '/sites/studio';
let app: AppClipboard;
let pending: Promise<unknown> = Promise.resolve();
const track = <T>(p: Promise<T>) => ((pending = p), p);
const bridge = {
  project: {
    apply: (batch: Parameters<ProjectSession['apply']>[0], opts: { label?: string } = {}) =>
      track(session.apply(batch, { label: opts.label ?? 'Edit', source: 'user' }).then(refresh)),
    undo: () => track(session.undo().then(refresh)),
    copy: (pageId: string, nodeId: string | string[], rev: number, key?: string) =>
      app.copy(
        () =>
          key === opening ? session.copy(pageId, nodeId, rev) : Promise.resolve({ ok: false, message: 'That project is no longer open.' }),
        (r) => (r.ok ? { kind: 'element', dir, projectId: session.state.manifest.projectId } : null)
      ),
    copyComponent: (definitionId: string, key: string) =>
      app.copy(
        () =>
          key === opening
            ? componentCopy(session.state, dir, definitionId)
            : { ok: false as const, message: 'That project is no longer open.' },
        (r) => (r.ok ? r.copy : null)
      ),
    // A paste into another project (#3475), as the app takes it: only the copy it holds, here placed as a node.insert of
    // the same definition stands in for the package import that lands it (main/controller.ts pasteComponent).
    pasteComponent: vi.fn(
      async (
        copyId: string,
        place: SavedInsertPlace,
        key: string,
        revision: number,
        _again?: { definitionId: string; place: SavedInsertPlace }
      ) => {
        const held = app.component(copyId);
        if (!held)
          return { ok: false, gone: true, message: 'Nothing was pasted. Something else has been copied since. Paste again to paste it.' };
        if (key !== opening) return { ok: false, message: 'The project was closed before the component could be pasted.' };
        const r = await session.apply(
          { operations: [{ type: 'node.insert', ...place, definitionId: held.copy.definitionId }], expectedRevision: revision },
          { label: `Paste ${held.copy.label}`, source: 'user' }
        );
        refresh(r);
        return r.ok
          ? {
              ok: true,
              nodeId: r.results![0].nodeId as string,
              definitionId: held.copy.definitionId,
              name: `${held.copy.label} 2`,
              revision: r.revision,
              entryId: r.entryId,
              notes: ['A link was left out.']
            }
          : { ok: false, message: r.error?.message };
      }
    ),
    saveLocalState: async () => {}
  },
  app: { heldCopy: async () => app.get() },
  ai: { stop: async () => {} },
  platform: 'darwin'
};
vi.stubGlobal('window', { builder: bridge });

interface Toast {
  text: string;
  kind: string;
}
interface EditorState {
  toasts: Toast[];
  snapshot: ProjectSnapshot | null;
  selection: ElementRef | null;
  layerSet: unknown;
  slotTarget: unknown;
  pageId: string | null;
  mode: 'edit' | 'preview';
  definitionMode: { definitionId: string; returnPageId: string } | null;
  templateMode: unknown;
}
interface Item {
  label?: string;
  disabled?: boolean;
  onSelect?: () => void;
}
const load = (path: string) => import(/* @vite-ignore */ path);
let actions: {
  selectPage: (pageId: string) => void;
  insertPlan: (spec: { definitionId: string }) => { at: unknown };
  insert: (spec: { definitionId: string }, label: string) => Promise<unknown>;
};
let store: { getState: () => EditorState; setState: (p: Partial<EditorState>) => void };
let clipboard: {
  copySelection: () => boolean;
  copyComponent: (definitionId: string) => boolean;
  pasteCopy: () => boolean;
  pasteFromMenu: () => void;
  forgetCopy: () => void;
  restoreHeldCopy: () => void;
  copiedHere: () => unknown;
  componentCopyHere: () => { definitionId: string; label: string } | null;
  confirmedComponentCopy: () => Promise<{ definitionId: string; label: string } | null>;
  componentPastePlace: (definitionId: string) => { at: unknown; refusal: string | null };
};
let menus: { copyPasteItems: (a: { copy: (() => void) | null; paste: (() => void) | null }) => Item[] };
const getState = () => store.getState();
const setState = (p: Partial<EditorState>) => store.setState(p);

function refresh<T>(r: T): T {
  setState({
    snapshot: {
      state: session.state,
      revision: session.revision,
      history: session.historyInfo(),
      workspaceKey: opening,
      aiBusy: false,
      dir
    } as unknown as ProjectSnapshot
  });
  return r;
}

async function loadEditor() {
  const packs = listThemes();
  vi.resetModules();
  // The editor has the app's theme packs, as main.tsx registers them: its own catalogue once the modules load again.
  (await load('../../src/catalogue/index')).registerPacks(packs);
  actions = await load('../../src/renderer/src/lib/actions');
  store = await load('../../src/renderer/src/store');
  clipboard = await load('../../src/renderer/src/lib/clipboard');
  menus = await load('../../src/renderer/src/panels/CopyPaste');
}

const dirs: string[] = [];
beforeEach(async () => {
  const d = mkdtempSync(join(tmpdir(), 'so-component-clipboard-'));
  dirs.push(d);
  session = await ProjectSession.create(d, createStarterState('business', 'Studio', false));
  app = new AppClipboard();
  // Back to the stand-in's own answer: a refusal a test queued and never used doesn't carry into the next one.
  bridge.project.pasteComponent.mockReset();
  opening = 'opening#component-clipboard';
  await loadEditor();
  setState({
    toasts: [],
    selection: null,
    layerSet: null,
    slotTarget: null,
    pageId: session.state.site.homePageId,
    definitionMode: null,
    templateMode: null,
    mode: 'edit'
  });
  refresh(null);
});
afterEach(async () => {
  await session.close();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

const homeId = () => session.state.site.homePageId;
const contactId = () => session.state.site.pageOrder.find((id) => session.state.pages[id].title === 'Contact')!;
const home: () => OwnerRef = () => ({ kind: 'page', id: homeId() });
const contact: () => OwnerRef = () => ({ kind: 'page', id: contactId() });
const ref = (owner: OwnerRef, nodeId: string): ElementRef => ({ owner, instancePath: [], nodeId });
const roots = (pageId: string) => session.state.pages[pageId].rootIds;
const nodeOf = (pageId: string, nodeId: string) => session.state.pages[pageId].nodes[nodeId] as InstanceNode;
const sectionOf = (componentId: string, pageId = homeId()) =>
  roots(pageId).find((id) => session.state.components[nodeOf(pageId, id).definitionId]?.componentId === componentId)!;
const definitions = () => Object.keys(session.state.components).sort();
const placementsOf = (definitionId: string, pageId: string) =>
  Object.values(session.state.pages[pageId].nodes).filter((n) => n.kind === 'instance' && n.definitionId === definitionId);
const entries = () => session.historyInfo().entries.filter((e) => e.applied).length;
const lastToast = () => getState().toasts.at(-1);
const items = () => {
  const list = menus.copyPasteItems({ copy: () => void clipboard.copySelection(), paste: () => clipboard.pasteFromMenu() });
  return { copy: list.find((i) => i.label === 'Copy')!, paste: list.find((i) => i.label?.startsWith('Paste'))! };
};

/** A section design of the project's own, "Pricing card", placed at the top of Home with an edit of its own. */
async function pricingCard(): Promise<{ definitionId: string; placed: string }> {
  const r = await bridge.project.apply(
    {
      operations: [
        {
          type: 'component.upsert',
          name: 'Pricing card',
          properties: { plan: { type: 'string', label: 'Plan', default: 'Starter' } },
          nodes: [
            { kind: 'element', id: 'root', tag: 'section', children: ['heading'] },
            { kind: 'text', id: 'heading', tag: 'h2', text: { $prop: 'plan' } }
          ]
        }
      ]
    },
    { label: 'Make a pricing card' }
  );
  expect(r.ok).toBe(true);
  const definitionId = r.results![0].definitionId as string;
  const placed = await bridge.project.apply(
    { operations: [{ type: 'node.insert', owner: home(), parentId: null, index: 0, definitionId, props: { plan: 'Business' } }] },
    { label: 'Place it' }
  );
  expect(placed.ok).toBe(true);
  return { definitionId, placed: placed.results![0].nodeId as string };
}

/** Copy component, and wait for the app to hold it. */
async function copyComponent(definitionId: string, label: string) {
  expect(clipboard.copyComponent(definitionId)).toBe(true);
  await vi.waitFor(() => expect(lastToast()?.text).toMatch(new RegExp(`^Copied ${label}\\.`)));
}

describe('Copy component', () => {
  it('pastes a fresh placement of the same definition on another page, named in the menus, as one step', async () => {
    const { definitionId, placed } = await pricingCard();
    const before = definitions();
    await copyComponent(definitionId, 'Pricing card');
    expect(app.get()).toMatchObject({
      kind: 'component',
      definitionId,
      label: 'Pricing card',
      dir,
      projectId: session.state.manifest.projectId
    });
    expect(app.get()).not.toHaveProperty('theme');
    actions.selectPage(contactId());
    expect(items().paste).toMatchObject({ label: 'Paste Pricing card', disabled: false });
    const n = entries();
    const count = roots(contactId()).length;
    items().paste.onSelect!();
    await vi.waitFor(() => expect(roots(contactId())).toHaveLength(count + 1));
    await pending;
    // One new placement, at the end of the page as Insert puts a section with nothing selected, with the design's own
    // starting content rather than the copied placement's.
    const pasted = nodeOf(contactId(), roots(contactId()).at(-1)!);
    expect(pasted.definitionId).toBe(definitionId);
    expect(pasted.id).not.toBe(placed);
    // The placement's own copy of the design's content holds nothing set of its own.
    expect(pasted.props.plan ?? 'Starter').toBe('Starter');
    expect(nodeOf(homeId(), placed).props.plan).toBe('Business');
    expect(definitions()).toEqual(before);
    expect(entries()).toBe(n + 1);
    expect(
      session
        .historyInfo()
        .entries.filter((e) => e.applied)
        .at(-1)?.label
    ).toBe('Paste Pricing card');
    await vi.waitFor(() => expect(getState().selection).toEqual(ref(contact(), pasted.id)));
    // Undo takes it back in one step.
    await bridge.project.undo();
    expect(roots(contactId())).toHaveLength(count);
    expect(definitions()).toEqual(before);
  });

  it('pastes with ⌘V after the selected section, where Insert would put it', async () => {
    const { definitionId } = await pricingCard();
    await copyComponent(definitionId, 'Pricing card');
    actions.selectPage(contactId());
    const first = roots(contactId())[0];
    setState({ selection: ref(contact(), first) });
    const planned = actions.insertPlan({ definitionId }).at;
    expect(clipboard.componentPastePlace(definitionId).at).toEqual(planned);
    expect(clipboard.pasteCopy()).toBe(true);
    await vi.waitFor(() => expect(nodeOf(contactId(), roots(contactId())[1]).definitionId).toBe(definitionId));
    expect(roots(contactId())[0]).toBe(first);
  });

  it('pastes a block beside the selected one, in the same container, as Insert puts a block', async () => {
    const made = await bridge.project.apply(
      {
        operations: [
          {
            type: 'component.upsert',
            name: 'Price tag',
            insertAs: 'element',
            properties: {},
            nodes: [
              { kind: 'element', id: 'root', tag: 'div', children: ['t'] },
              { kind: 'text', id: 't', tag: 'p', text: '£20' }
            ]
          }
        ]
      },
      { label: 'Make a price tag' }
    );
    expect(made.ok).toBe(true);
    const definitionId = made.results![0].definitionId as string;
    // Inserted on Contact with nothing selected: a block goes into a new section at the end of the page.
    actions.selectPage(contactId());
    await actions.insert({ definitionId }, 'Price tag');
    await pending;
    const first = getState().selection!;
    expect(first.owner).toEqual(contact());
    const parentOf = (nodeId: string) =>
      Object.values(session.state.pages[contactId()].nodes).find(
        (n) => n.kind === 'instance' && Object.values(n.slots ?? {}).some((ids) => ids.includes(nodeId))
      ) as InstanceNode;
    const section = parentOf(first.nodeId);
    expect(section).toBeTruthy();
    const before = definitions();
    const rootCount = roots(contactId()).length;
    await copyComponent(definitionId, 'Price tag');
    expect(clipboard.componentPastePlace(definitionId).at).toEqual(actions.insertPlan({ definitionId }).at);
    expect(clipboard.pasteCopy()).toBe(true);
    await vi.waitFor(() => expect(placementsOf(definitionId, contactId())).toHaveLength(2));
    // Right after the selected one, in its section: no new section, and no new definition.
    const list = Object.values(parentOf(first.nodeId).slots ?? {}).find((ids) => ids.includes(first.nodeId))!;
    const pasted = list[list.indexOf(first.nodeId) + 1];
    expect(nodeOf(contactId(), pasted).definitionId).toBe(definitionId);
    expect(parentOf(pasted).id).toBe(section.id);
    expect(roots(contactId())).toHaveLength(rootCount);
    expect(definitions()).toEqual(before);
  });

  it('pastes a theme component as the installed theme original, never a new definition', async () => {
    const gallery = sectionOf('media.gallery');
    const definitionId = nodeOf(homeId(), gallery).definitionId;
    expect(session.state.components[definitionId].owner).toBe('theme');
    const before = definitions();
    const lock = structuredClone(session.state.themeLock.components[definitionId]);
    await copyComponent(definitionId, 'Gallery');
    expect(app.get()).toMatchObject({
      kind: 'component',
      definitionId,
      theme: { packId: session.state.site.themeId, componentId: 'media.gallery' }
    });
    actions.selectPage(contactId());
    const count = placementsOf(definitionId, contactId()).length;
    expect(clipboard.pasteCopy()).toBe(true);
    await vi.waitFor(() => expect(placementsOf(definitionId, contactId())).toHaveLength(count + 1));
    expect(definitions()).toEqual(before);
    expect(session.state.components[definitionId].owner).toBe('theme');
    expect(session.state.themeLock.components[definitionId]).toEqual(lock);
  });

  it('says so, and pastes nothing, when the component was deleted after it was copied', async () => {
    const { definitionId } = await pricingCard();
    await copyComponent(definitionId, 'Pricing card');
    const removed = await bridge.project.apply(
      {
        operations: [
          { type: 'node.remove', owner: home(), nodeId: roots(homeId())[0] },
          { type: 'component.remove', definitionId }
        ]
      },
      { label: 'Delete it' }
    );
    expect(removed.ok).toBe(true);
    actions.selectPage(contactId());
    const sent = vi.spyOn(session, 'apply');
    // Still offered: choosing it says why nothing was pasted.
    expect(items().paste).toMatchObject({ label: 'Paste Pricing card', disabled: false });
    items().paste.onSelect!();
    await vi.waitFor(() =>
      expect(lastToast()).toMatchObject({ kind: 'info', text: expect.stringMatching(/Nothing was pasted\. Pricing card has been deleted/) })
    );
    expect(sent).not.toHaveBeenCalled();
    // Undo brings it back, and the copy pastes again.
    await bridge.project.undo();
    sent.mockRestore();
    const count = roots(contactId()).length;
    expect(clipboard.pasteCopy()).toBe(true);
    await vi.waitFor(() => expect(roots(contactId())).toHaveLength(count + 1));
  });

  it('keeps the copy when the project is closed and opened again, and pastes it into another project through the app (#3475)', async () => {
    const { definitionId } = await pricingCard();
    await copyComponent(definitionId, 'Pricing card');
    const held = app.get() as ComponentCopy;
    expect(held).toMatchObject({ id: expect.stringMatching(/^cp_/), role: 'section' });
    // Closed and opened again: another opening of the same project, which places the component itself.
    clipboard.forgetCopy();
    opening = 'opening#again';
    refresh(null);
    actions.selectPage(contactId());
    expect(items().paste).toMatchObject({ label: 'Paste Pricing card', disabled: false });
    const count = roots(contactId()).length;
    expect(clipboard.pasteCopy()).toBe(true);
    await vi.waitFor(() => expect(roots(contactId())).toHaveLength(count + 1));
    await pending;
    expect(bridge.project.pasteComponent).not.toHaveBeenCalled();
    // Another project (a duplicate has a projectId of its own): on offer, and the app pastes the copy it holds there,
    // where Insert puts a section of its role: after the one selected.
    clipboard.forgetCopy();
    const another = () =>
      setState({
        snapshot: {
          ...getState().snapshot!,
          state: { ...session.state, manifest: { ...session.state.manifest, projectId: 'another' } }
        } as ProjectSnapshot
      });
    another();
    expect(items().paste).toMatchObject({ label: 'Paste Pricing card', disabled: false });
    const first = roots(contactId())[0];
    setState({ selection: ref(contact(), first) });
    const revision = getState().snapshot!.revision;
    expect(clipboard.pasteCopy()).toBe(true);
    await vi.waitFor(() => expect(bridge.project.pasteComponent).toHaveBeenCalledTimes(1));
    expect(bridge.project.pasteComponent).toHaveBeenCalledWith(
      held.id,
      { owner: contact(), parentId: null, index: 1 },
      opening,
      revision,
      undefined
    );
    await vi.waitFor(() => expect(nodeOf(contactId(), roots(contactId())[1]).definitionId).toBe(definitionId));
    const pasted = roots(contactId())[1];
    // Selected where it went, and what landed differently said: its own name here, and what was left out.
    another();
    await vi.waitFor(() => expect(getState().selection).toEqual(ref(contact(), pasted)));
    expect(lastToast()).toMatchObject({
      kind: 'info',
      text: 'This project already has a different Pricing card, so it was added as Pricing card 2. A link was left out.'
    });
  });

  it('pastes a theme’s component into another project through the app, placed as that project’s version of it (#3480)', async () => {
    // The theme's Callout box, a block: placed into a section, as Insert places one.
    const page = { kind: 'page' as const, id: homeId() };
    const made = await bridge.project.apply(
      {
        operations: [
          { type: 'node.insert', newNodeId: 'n_calloutsection', owner: page, parentId: null, componentId: 'layout.section' },
          { type: 'node.insert', owner: page, parentId: 'n_calloutsection', slot: 'content', componentId: 'block.callout' },
          { type: 'node.insert', newNodeId: 'n_targetsection', owner: contact(), parentId: null, index: 0, componentId: 'layout.section' }
        ]
      },
      { label: 'Callout' }
    );
    expect(made.ok).toBe(true);
    const definitionId = 'foundation.block.callout';
    expect(session.state.components[definitionId]).toMatchObject({ owner: 'theme', name: 'Callout box' });
    expect(clipboard.copyComponent(definitionId)).toBe(true);
    await vi.waitFor(() =>
      expect(lastToast()?.text).toBe(
        'Copied Callout box. Paste it on any page with ⌘V, in this project or another using the Foundation theme.'
      )
    );
    const held = app.get() as ComponentCopy;
    expect(held.theme).toMatchObject({ packId: 'foundation', componentId: 'block.callout' });
    // Another project using the theme, which hasn't placed the Callout box yet: on offer, and planned for the theme's
    // own, a block, so it goes into the selected section rather than after it.
    clipboard.forgetCopy();
    const another = (installed: boolean, themeId = session.state.site.themeId) =>
      setState({
        snapshot: {
          ...getState().snapshot!,
          state: {
            ...session.state,
            site: { ...session.state.site, themeId },
            manifest: { ...session.state.manifest, projectId: 'another' },
            components: Object.fromEntries(Object.entries(session.state.components).filter(([id]) => installed || id !== definitionId))
          }
        } as ProjectSnapshot
      });
    actions.selectPage(contactId());
    another(false);
    expect(items().paste).toMatchObject({ label: 'Paste Callout box', disabled: false });
    const first = roots(contactId())[0];
    expect(first).toBe('n_targetsection');
    setState({ selection: ref(contact(), first) });
    expect(clipboard.pasteCopy()).toBe(true);
    await vi.waitFor(() => expect(bridge.project.pasteComponent).toHaveBeenCalledTimes(1));
    const [copyId, place, key, , again] = vi.mocked(bridge.project.pasteComponent).mock.calls[0];
    expect([copyId, key, again]).toEqual([held.id, opening, undefined]);
    expect(place).toMatchObject({ owner: contact(), parentId: first, slot: expect.any(String) });
    await vi.waitFor(() => expect(placementsOf(definitionId, contactId())).toHaveLength(1));
    // The stand-in's answer, once the editor has been shown the change: the session holds the placement before it
    // has saved it, and the stand-in's refresh (this project's own snapshot) must not land after another one's below.
    await vi.mocked(bridge.project.pasteComponent).mock.results[0].value;
    const pasted = placementsOf(definitionId, contactId())[0].id;
    // Selected, with what main said; never a note that it took another name.
    another(true);
    await vi.waitFor(() => expect(getState().selection).toEqual(ref(contact(), pasted)));
    expect(lastToast()).toMatchObject({ kind: 'info', text: 'A link was left out.' });
    // A refusal from main is said where it was pasted, and nothing lands.
    bridge.project.pasteComponent.mockResolvedValueOnce({
      ok: false,
      message:
        'Nothing was pasted. This project’s Callout box was changed outside the Foundation theme, so it is no longer the theme’s own Callout box.'
    } as never);
    const count = placementsOf(definitionId, contactId()).length;
    const sent = bridge.project.pasteComponent.mock.calls.length;
    expect(clipboard.pasteCopy()).toBe(true);
    await vi.waitFor(() => expect(bridge.project.pasteComponent).toHaveBeenCalledTimes(sent + 1), { timeout: 5000 });
    await vi.waitFor(() =>
      expect(lastToast()).toMatchObject({ kind: 'error', text: expect.stringMatching(/changed outside the Foundation theme/) })
    );
    expect(placementsOf(definitionId, contactId())).toHaveLength(count);
    // A project using another theme, without the Callout box, is told so before any place is planned.
    another(false, 'foundation-alt');
    const calls = bridge.project.pasteComponent.mock.calls.length;
    expect(clipboard.pasteCopy()).toBe(true);
    await vi.waitFor(() =>
      expect(lastToast()).toMatchObject({
        kind: 'info',
        text: 'Nothing was pasted. Callout box comes with the Foundation theme, which this project doesn’t use.'
      })
    );
    expect(bridge.project.pasteComponent).toHaveBeenCalledTimes(calls);
    // Taken up again when the editor loads, still on offer elsewhere.
    await loadEditor();
    setState({
      toasts: [],
      selection: null,
      layerSet: null,
      slotTarget: null,
      pageId: contactId(),
      definitionMode: null,
      templateMode: null,
      mode: 'edit'
    });
    refresh(null);
    another(true);
    clipboard.restoreHeldCopy();
    await vi.waitFor(() => expect(clipboard.copiedHere()).toMatchObject({ kind: 'component', label: 'Callout box', travels: true }));
  });

  it('says why a copy the app no longer holds is not pasted into another project (#3475)', async () => {
    // The app took another copy meanwhile (another window's, say): what it says is said, and nothing lands.
    const { definitionId: card } = await pricingCard();
    await copyComponent(card, 'Pricing card');
    await app.copy(
      () => ({ ok: true }),
      () => ({ kind: 'element', dir, projectId: 'elsewhere' })
    );
    setState({
      snapshot: {
        ...getState().snapshot!,
        state: { ...session.state, manifest: { ...session.state.manifest, projectId: 'another' } }
      } as ProjectSnapshot
    });
    const count = roots(contactId()).length;
    expect(clipboard.pasteCopy()).toBe(true);
    await vi.waitFor(() =>
      expect(lastToast()).toMatchObject({ kind: 'error', text: expect.stringMatching(/Something else has been copied since/) })
    );
    expect(roots(contactId())).toHaveLength(count);
    // Another computer's project, shown as a guest in its live session, is not offered it.
    expect(clipboard.copiedHere()).toMatchObject({ kind: 'component', label: 'Pricing card' });
    (store.setState as (p: object) => void)({
      remote: { ...(getState() as unknown as { remote: object }).remote, phase: 'admitted', joinId: 'j1' },
      snapshot: { ...getState().snapshot!, workspaceKey: 'remote:j1' }
    });
    expect(clipboard.copiedHere()).toBeNull();
  });

  it('is taken up again when the editor loads, from the app’s clipboard', async () => {
    const { definitionId } = await pricingCard();
    await copyComponent(definitionId, 'Pricing card');
    await loadEditor();
    setState({
      toasts: [],
      selection: null,
      layerSet: null,
      slotTarget: null,
      pageId: contactId(),
      definitionMode: null,
      templateMode: null,
      mode: 'edit'
    });
    refresh(null);
    expect(clipboard.copiedHere()).toBeNull();
    clipboard.restoreHeldCopy();
    await vi.waitFor(() => expect(clipboard.copiedHere()).toMatchObject({ kind: 'component', label: 'Pricing card' }));
    const count = roots(contactId()).length;
    expect(clipboard.pasteCopy()).toBe(true);
    await vi.waitFor(() => expect(nodeOf(contactId(), roots(contactId()).at(-1)!).definitionId).toBe(definitionId));
    expect(roots(contactId())).toHaveLength(count + 1);
  });
});

describe('a component pasted into another project (#3475)', () => {
  /** The project shown as another one, with what `edit` changes of it: the same session underneath, behind the stub. */
  const asAnother = (edit: (st: typeof session.state) => typeof session.state = (st) => st) =>
    setState({
      snapshot: {
        ...getState().snapshot!,
        state: edit({ ...session.state, manifest: { ...session.state.manifest, projectId: 'another' } })
      } as ProjectSnapshot
    });

  it('goes beside a selected placement of the component it would land as, and into one of another', async () => {
    const made = await bridge.project.apply(
      {
        operations: [
          {
            type: 'component.upsert',
            name: 'Callout',
            insertAs: 'element',
            properties: {},
            nodes: [
              { kind: 'element', id: 'root', tag: 'div', children: ['body'] },
              { kind: 'slot', id: 'body', slot: 'content' }
            ],
            slots: { content: { label: 'Content' } }
          }
        ]
      },
      { label: 'Make a callout' }
    );
    expect(made.ok).toBe(true);
    const definitionId = made.results![0].definitionId as string;
    actions.selectPage(contactId());
    await actions.insert({ definitionId }, 'Callout');
    await pending;
    const placed = getState().selection!;
    await copyComponent(definitionId, 'Callout');
    const held = app.get() as ComponentCopy;
    expect(held.origin).toBe(`${session.state.manifest.projectId}/${definitionId}`);
    const section = Object.values(session.state.pages[contactId()].nodes).find(
      (n) => n.kind === 'instance' && Object.values(n.slots ?? {}).some((ids) => ids.includes(placed.nodeId))
    ) as InstanceNode;
    const index = Object.values(section.slots!)
      .find((ids) => ids.includes(placed.nodeId))!
      .indexOf(placed.nodeId);
    const inSlot = { owner: contact(), parentId: placed.nodeId, slot: 'content' };
    // Another project's Callout of its own, which the paste never lands as: the copy goes into its slot.
    clipboard.forgetCopy();
    asAnother();
    setState({ selection: placed });
    expect(clipboard.pasteCopy()).toBe(true);
    await vi.waitFor(() => expect(bridge.project.pasteComponent).toHaveBeenCalledTimes(1));
    expect(vi.mocked(bridge.project.pasteComponent).mock.calls[0][1]).toEqual(inSlot);
    expect(vi.mocked(bridge.project.pasteComponent).mock.calls[0][4]).toBeUndefined();
    await pending;
    // One that came from the Callout copied, which the paste lands as while it is unchanged: beside it then, as Insert
    // puts another of it, and into its slot when it has changed here and the paste lands as a component of its own.
    const imported = (st: typeof session.state) => ({
      ...st,
      components: {
        ...st.components,
        [definitionId]: {
          ...st.components[definitionId],
          provenance: { importedFrom: definitionId, importedFromProject: session.state.manifest.projectId }
        }
      }
    });
    const beside = {
      definitionId,
      place: {
        owner: contact(),
        parentId: section.id,
        slot: Object.keys(section.slots!).find((k) => section.slots![k].includes(placed.nodeId)),
        index: index + 1
      }
    };
    asAnother(imported);
    setState({ selection: placed });
    expect(clipboard.pasteCopy()).toBe(true);
    await vi.waitFor(() => expect(bridge.project.pasteComponent).toHaveBeenCalledTimes(2));
    expect(vi.mocked(bridge.project.pasteComponent).mock.calls[1].slice(1, 5)).toEqual([inSlot, opening, expect.any(Number), beside]);
    await pending;
    // A part of the placement selected counts as the placement, as Insert reads it.
    const root = session.state.components[definitionId].tree!.rootIds[0];
    asAnother(imported);
    setState({ selection: { owner: placed.owner, instancePath: [placed.nodeId], nodeId: root } });
    expect(clipboard.pasteCopy()).toBe(true);
    await vi.waitFor(() => expect(bridge.project.pasteComponent).toHaveBeenCalledTimes(3));
    expect(vi.mocked(bridge.project.pasteComponent).mock.calls[2][4]).toEqual(beside);
  });

  it('says at Copy when it can’t go into another project, and is then offered only in its own', async () => {
    const { definitionId } = await pricingCard();
    vi.spyOn(bridge.project, 'copyComponent').mockImplementationOnce((id: string, key: string) =>
      app.copy(
        () => {
          const r = componentCopy(session.state, dir, id);
          return key === opening && r.ok
            ? { ok: true as const, copy: { ...r.copy, stays: 'The image “Waves” is missing from the project folder.' } }
            : { ok: false as const, message: 'That project is no longer open.' };
        },
        (r) => (r.ok ? r.copy : null)
      )
    );
    await copyComponent(definitionId, 'Pricing card');
    expect(lastToast()?.text).toBe(
      'Copied Pricing card. Paste it on any page of this project with ⌘V to add another. It can’t go into another project: The image “Waves” is missing from the project folder.'
    );
    actions.selectPage(contactId());
    expect(items().paste).toMatchObject({ label: 'Paste Pricing card', disabled: false });
    asAnother();
    expect(items().paste).toMatchObject({ label: 'Paste', disabled: true });
  });

  it('falls back to a component copied before when one asked for in a project that then closed is refused', async () => {
    const { definitionId } = await pricingCard();
    await copyComponent(definitionId, 'Pricing card');
    const first = app.get() as ComponentCopy;
    // Copy component again, which the app refuses once the project has closed meanwhile.
    let refuse!: () => void;
    vi.spyOn(bridge.project, 'copyComponent').mockImplementationOnce(() =>
      app.copy(
        () =>
          new Promise<{ ok: false; message: string }>((r) => (refuse = () => r({ ok: false, message: 'That project is no longer open.' }))),
        () => null
      )
    );
    const gallery = nodeOf(homeId(), sectionOf('media.gallery')).definitionId;
    expect(clipboard.copyComponent(gallery)).toBe(true);
    clipboard.forgetCopy();
    refuse();
    // The next project: Pricing card, which the app still holds, is what Paste pastes.
    opening = 'opening#next';
    refresh(null);
    asAnother();
    actions.selectPage(contactId());
    await vi.waitFor(() => expect(items().paste).toMatchObject({ label: 'Paste Pricing card', disabled: false }));
    expect(clipboard.pasteCopy()).toBe(true);
    await vi.waitFor(() => expect(bridge.project.pasteComponent).toHaveBeenCalledTimes(1));
    expect(vi.mocked(bridge.project.pasteComponent).mock.calls[0][0]).toBe(first.id);
  });
});

describe('copying from the Components tab (#3473)', () => {
  const projectOwned = () => Object.values(session.state.components).filter((d) => d.owner === 'project').length;

  it('pastes a theme block the site hasn’t installed by installing the theme’s original with its placement, as one step', async () => {
    const listed = getTheme(session.state.site.themeId).components.find(
      (c) => c.category !== 'shell' && c.insertAs === 'element' && !Object.hasOwn(session.state.components, c.id)
    )!;
    expect(listed).toBeTruthy();
    const own = projectOwned();
    await copyComponent(listed.id, listed.name);
    expect(app.get()).toMatchObject({
      kind: 'component',
      definitionId: listed.id,
      role: 'element',
      theme: { componentId: listed.componentId }
    });
    actions.selectPage(contactId());
    const n = entries();
    expect(clipboard.pasteCopy()).toBe(true);
    await vi.waitFor(() => expect(placementsOf(listed.id, contactId())).toHaveLength(1));
    await pending;
    // Installed as the theme's own, with its record of the theme's version, and no component of the project's own.
    expect(session.state.components[listed.id].owner).toBe('theme');
    expect(session.state.themeLock.components[listed.id]?.componentId).toBe(listed.componentId);
    expect(projectOwned()).toBe(own);
    expect(entries()).toBe(n + 1);
    await vi.waitFor(() => expect(getState().selection?.owner).toEqual(contact()));
    // One Undo takes back the placement and the install together.
    await bridge.project.undo();
    expect(placementsOf(listed.id, contactId())).toHaveLength(0);
    expect(Object.hasOwn(session.state.components, listed.id)).toBe(false);
  });

  it('pastes the theme’s original beside a selected placement of the author’s own version of it, never another copy', async () => {
    const gallery = session.state.components[nodeOf(homeId(), sectionOf('media.gallery')).definitionId];
    const made = await bridge.project.apply(
      { operations: [{ type: 'component.duplicate', definitionId: gallery.id, name: 'My gallery' }] },
      { label: 'Duplicate' }
    );
    expect(made.ok).toBe(true);
    const mine = made.results![0].definitionId as string;
    const placed = await bridge.project.apply(
      { operations: [{ type: 'node.insert', owner: contact(), parentId: null, index: 0, definitionId: mine }] },
      { label: 'Place it' }
    );
    const version = placed.results![0].nodeId as string;
    const definitionsBefore = definitions();
    await copyComponent(gallery.id, gallery.name);
    actions.selectPage(contactId());
    setState({ selection: ref(contact(), version) });
    const n = entries();
    expect(clipboard.pasteCopy()).toBe(true);
    await vi.waitFor(() => expect(placementsOf(gallery.id, contactId())).toHaveLength(1));
    await pending;
    // Right after the author's version, as the original it is: the same theme definition, and nothing new defined.
    expect(roots(contactId())[0]).toBe(version);
    expect(nodeOf(contactId(), roots(contactId())[1]).definitionId).toBe(gallery.id);
    expect(definitions()).toEqual(definitionsBefore);
    expect(entries()).toBe(n + 1);
    await bridge.project.undo();
    expect(placementsOf(gallery.id, contactId())).toHaveLength(0);
    expect(roots(contactId())[0]).toBe(version);
  });

  it('pastes a theme block beside a selected version of it that takes content, never into that version’s slot', async () => {
    const callout = getTheme(session.state.site.themeId).components.find((c) => c.componentId === 'block.callout')!;
    const made = await bridge.project.apply(
      { operations: [{ type: 'component.duplicate', definitionId: callout.id, name: 'My callout' }] },
      { label: 'Duplicate' }
    );
    expect(made.ok).toBe(true);
    const mine = made.results![0].definitionId as string;
    // The author's version (an editable copy of the theme's code) takes content of its own, in a slot.
    const slotted = await bridge.project.apply(
      { operations: [{ type: 'component.setSlot', definitionId: mine, slot: 'extra', label: 'Extra' }] },
      { label: 'Add a slot' }
    );
    expect(slotted.ok, JSON.stringify(slotted)).toBe(true);
    const section = await bridge.project.apply(
      { operations: [{ type: 'node.insert', owner: contact(), parentId: null, index: 0, componentId: 'layout.section' }] },
      { label: 'Add section' }
    );
    const sectionId = section.results![0].nodeId as string;
    const placed = await bridge.project.apply(
      { operations: [{ type: 'node.insert', owner: contact(), parentId: sectionId, slot: 'content', definitionId: mine }] },
      { label: 'Place it' }
    );
    const version = placed.results![0].nodeId as string;
    const own = projectOwned();
    await copyComponent(callout.id, callout.name);
    actions.selectPage(contactId());
    setState({ selection: ref(contact(), version) });
    expect(clipboard.pasteCopy()).toBe(true);
    await vi.waitFor(() => expect(placementsOf(callout.id, contactId())).toHaveLength(1));
    // In the section's content, right after the author's version, and nothing in that version's own slot.
    const content = nodeOf(contactId(), sectionId).slots!.content;
    expect(content.slice(content.indexOf(version), content.indexOf(version) + 2)).toEqual([
      version,
      placementsOf(callout.id, contactId())[0].id
    ]);
    expect(nodeOf(contactId(), version).slots?.extra ?? []).toEqual([]);
    expect(projectOwned()).toBe(own);
  });

  it('pastes the original right beside a selected version inside a section, not after that section', async () => {
    const gallery = session.state.components[nodeOf(homeId(), sectionOf('media.gallery')).definitionId];
    const made = await bridge.project.apply(
      { operations: [{ type: 'component.duplicate', definitionId: gallery.id, name: 'My gallery' }] },
      { label: 'Duplicate' }
    );
    const mine = made.results![0].definitionId as string;
    // A version of a version, placed inside a Section's content.
    const again = await bridge.project.apply(
      { operations: [{ type: 'component.duplicate', definitionId: mine, name: 'My gallery again' }] },
      { label: 'Duplicate again' }
    );
    const deeper = again.results![0].definitionId as string;
    const section = await bridge.project.apply(
      { operations: [{ type: 'node.insert', owner: contact(), parentId: null, index: 0, componentId: 'layout.section' }] },
      { label: 'Add section' }
    );
    const sectionId = section.results![0].nodeId as string;
    const placed = await bridge.project.apply(
      { operations: [{ type: 'node.insert', owner: contact(), parentId: sectionId, slot: 'content', definitionId: deeper }] },
      { label: 'Place it' }
    );
    const version = placed.results![0].nodeId as string;
    // Something after it in the same list, so the original has to land between them rather than at the end.
    const after = await bridge.project.apply(
      {
        operations: [{ type: 'node.insert', owner: contact(), parentId: sectionId, slot: 'content', primitive: 'heading', text: 'After' }]
      },
      { label: 'Add a heading' }
    );
    const heading = after.results![0].nodeId as string;
    const rootsBefore = [...roots(contactId())];
    await copyComponent(gallery.id, gallery.name);
    actions.selectPage(contactId());
    setState({ selection: ref(contact(), version) });
    expect(clipboard.pasteCopy()).toBe(true);
    await vi.waitFor(() => expect(placementsOf(gallery.id, contactId())).toHaveLength(1));
    expect(nodeOf(contactId(), sectionId).slots!.content.slice(-3)).toEqual([
      version,
      placementsOf(gallery.id, contactId())[0].id,
      heading
    ]);
    expect(roots(contactId())).toEqual(rootsBefore);
  });

  it('pastes the original into a version edited everywhere when its root is selected, as Insert would', async () => {
    const sectionDef = getTheme(session.state.site.themeId).components.find((d) => d.componentId === 'layout.section')!;
    const made = await bridge.project.apply(
      { operations: [{ type: 'component.duplicate', definitionId: sectionDef.id, name: 'My section' }] },
      { label: 'Duplicate' }
    );
    const mine = made.results![0].definitionId as string;
    // A design of the author's whose one root is a placement of their version of Section.
    const placed = await bridge.project.apply(
      { operations: [{ type: 'node.insert', owner: contact(), parentId: null, definitionId: mine }] },
      { label: 'Place it' }
    );
    const wrapped = await bridge.project.apply(
      {
        operations: [{ type: 'component.createFromNode', owner: contact(), nodeId: placed.results![0].nodeId as string, name: 'Wrapper' }]
      },
      { label: 'Create component' }
    );
    const wrapper = wrapped.results![0].definitionId as string;
    const tree = session.state.components[wrapper].tree!;
    expect((tree.nodes[tree.rootIds[0]] as InstanceNode).definitionId).toBe(mine);
    const owner: OwnerRef = { kind: 'component', id: wrapper };
    await copyComponent(sectionDef.id, sectionDef.name);
    setState({ definitionMode: { definitionId: wrapper, returnPageId: homeId() }, selection: ref(owner, tree.rootIds[0]) });
    const planned = clipboard.componentPastePlace(sectionDef.id).at as { owner: OwnerRef; parentId: string | null } | null;
    // Never beside the design's one root: inside it, where Insert puts one.
    expect(planned?.parentId).not.toBeNull();
    expect(planned).toEqual(actions.insertPlan({ definitionId: sectionDef.id }).at);
  });

  it('pastes the original once the project no longer has it installed, from the theme it ships with', async () => {
    const gallery = session.state.components[nodeOf(homeId(), sectionOf('media.gallery')).definitionId];
    await copyComponent(gallery.id, gallery.name);
    // Every placement of the original goes, and with it the original (the author switched them all to a version).
    const r = await bridge.project.apply(
      {
        operations: [
          { type: 'node.remove', owner: home(), nodeId: sectionOf('media.gallery') },
          { type: 'component.remove', definitionId: gallery.id }
        ]
      },
      { label: 'Remove it' }
    );
    expect(r.ok).toBe(true);
    expect(Object.hasOwn(session.state.components, gallery.id)).toBe(false);
    actions.selectPage(contactId());
    expect(clipboard.pasteCopy()).toBe(true);
    await vi.waitFor(() => expect(placementsOf(gallery.id, contactId())).toHaveLength(1));
    expect(session.state.components[gallery.id].owner).toBe('theme');
  });
});

describe('one clipboard: the latest copy wins', () => {
  it('replaces a copied component with copied content, and copied content with a component', async () => {
    const { definitionId } = await pricingCard();
    const gallery = sectionOf('media.gallery');
    await copyComponent(definitionId, 'Pricing card');
    // Content copied after it replaces it.
    setState({ selection: ref(home(), gallery) });
    clipboard.copySelection();
    await vi.waitFor(() => expect(lastToast()?.text).toMatch(/^Copied Gallery/));
    expect(app.get()).toMatchObject({ kind: 'element' });
    expect(items().paste.label).toBe('Paste');
    actions.selectPage(contactId());
    let count = roots(contactId()).length;
    expect(clipboard.pasteCopy()).toBe(true);
    await vi.waitFor(() => expect(roots(contactId())).toHaveLength(count + 1));
    await pending;
    expect(session.state.components[nodeOf(contactId(), roots(contactId()).at(-1)!).definitionId].componentId).toBe('media.gallery');
    // A component copied after that replaces the content.
    await copyComponent(definitionId, 'Pricing card');
    expect(app.get()).toMatchObject({ kind: 'component', definitionId });
    count = roots(contactId()).length;
    expect(clipboard.pasteCopy()).toBe(true);
    await vi.waitFor(() => expect(roots(contactId())).toHaveLength(count + 1));
    expect(nodeOf(contactId(), roots(contactId()).at(-1)!).definitionId).toBe(definitionId);
  });

  it('pastes the component when ⌘V follows Copy component at once, before the copy of content asked for first is taken', async () => {
    const { definitionId } = await pricingCard();
    setState({ selection: ref(home(), sectionOf('media.gallery')) });
    clipboard.copySelection();
    clipboard.copyComponent(definitionId);
    actions.selectPage(contactId());
    const count = roots(contactId()).length;
    expect(clipboard.pasteCopy()).toBe(true);
    await vi.waitFor(() => expect(roots(contactId())).toHaveLength(count + 1));
    await pending;
    expect(nodeOf(contactId(), roots(contactId()).at(-1)!).definitionId).toBe(definitionId);
    await vi.waitFor(() => expect(app.get()).toMatchObject({ kind: 'component', definitionId }));
  });

  it('falls back to the copy before it when Copy component is refused', async () => {
    setState({ selection: ref(home(), sectionOf('media.gallery')) });
    clipboard.copySelection();
    await vi.waitFor(() => expect(lastToast()?.text).toMatch(/^Copied Gallery/));
    // The project open now is another opening than the one the editor still shows: the app refuses the copy.
    const { definitionId } = await pricingCard();
    const shown = opening;
    opening = 'opening#elsewhere';
    clipboard.copyComponent(definitionId);
    opening = shown;
    await vi.waitFor(() => expect(lastToast()).toMatchObject({ kind: 'error', text: 'That project is no longer open.' }));
    expect(app.get()).toMatchObject({ kind: 'element' });
    expect(items().paste.label).toBe('Paste');
    actions.selectPage(contactId());
    const count = roots(contactId()).length;
    expect(clipboard.pasteCopy()).toBe(true);
    await vi.waitFor(() => expect(roots(contactId())).toHaveLength(count + 1));
    expect(session.state.components[nodeOf(contactId(), roots(contactId()).at(-1)!).definitionId].componentId).toBe('media.gallery');
  });
});

describe('the copied component offered to an AI chat message (#3476)', () => {
  it('is the component Copy component holds in this project, and nothing else on the clipboard', async () => {
    const { definitionId } = await pricingCard();
    expect(clipboard.componentCopyHere()).toBeNull();
    expect(await clipboard.confirmedComponentCopy()).toBeNull();
    await copyComponent(definitionId, 'Pricing card');
    expect(clipboard.componentCopyHere()).toEqual({ definitionId, label: 'Pricing card' });
    expect(await clipboard.confirmedComponentCopy()).toEqual({ definitionId, label: 'Pricing card' });
    // Another project open: not offered.
    const shown = getState().snapshot!;
    setState({
      snapshot: { ...shown, state: { ...session.state, manifest: { ...session.state.manifest, projectId: 'another' } } } as ProjectSnapshot
    });
    expect(clipboard.componentCopyHere()).toBeNull();
    setState({ snapshot: shown });
    // Deleted from the project since it was copied: not offered.
    setState({
      snapshot: {
        ...shown,
        state: {
          ...session.state,
          components: Object.fromEntries(Object.entries(session.state.components).filter(([id]) => id !== definitionId))
        }
      } as ProjectSnapshot
    });
    expect(clipboard.componentCopyHere()).toBeNull();
    setState({ snapshot: shown });
    // Content copied from a page replaces it, and is never offered.
    setState({ selection: ref(home(), roots(session.state.site.homePageId)[0]) });
    expect(clipboard.copySelection()).toBe(true);
    await vi.waitFor(() => expect(clipboard.copiedHere()).toMatchObject({ kind: 'element' }));
    expect(clipboard.componentCopyHere()).toBeNull();
    expect(await clipboard.confirmedComponentCopy()).toBeNull();
  });

  it('attaches nothing when the Copy it would attach is refused', async () => {
    const { definitionId } = await pricingCard();
    // The project the Copy is taken in has closed by the time the app takes it: refused.
    opening = 'opening#gone';
    expect(clipboard.copyComponent(definitionId)).toBe(true);
    expect(clipboard.componentCopyHere()).toEqual({ definitionId, label: 'Pricing card' });
    expect(await clipboard.confirmedComponentCopy()).toBeNull();
  });
});
