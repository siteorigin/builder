/**
 * Text typed on the canvas, kept through a crash (#3839): what a kept draft finds when it comes back (its element as it
 * was, changed since in its words or in the field it writes, gone, or holding the text already), how it is kept and
 * dropped as its edit goes (saved, held until the held edit is saved or discarded, answered with nothing to write, left
 * without), and what is offered back when a project opens or the canvas loses an edit: never a draft whose text is
 * already in the project, nor one still open on the page, nor one read for an opening that has gone.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectSnapshot } from '@shared/api';
import type { ElementRef, InstanceNode, ProjectState, RichText, TextNode } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { collectionIndexRoutes, linkRoutes } from '@shared/archives';
import { blocksFromDom, richDom } from '../../src/renderer/src/lib/richtext';

interface Sent {
  opening: string;
  id: string;
  kind: string;
  seq: number;
  data: { text: string };
}
const kept: Sent[] = [];
const dropped: Array<{ opening: string; id: string; upTo?: number }> = [];
let stored: unknown[] = [];
/** Answers the read of an opening's drafts, when a test holds it back. */
let reading: ((opening: string) => Promise<unknown[]>) | null = null;
vi.stubGlobal('window', {
  builder: {
    project: {
      saveLocalState: async () => undefined,
      keepDraft: async (opening: string, d: Omit<Sent, 'opening'>) => (kept.push({ opening, ...d }), true),
      dropDraft: async (opening: string, id: string, upTo?: number) => void dropped.push({ opening, id, upTo }),
      keptDrafts: (opening: string) => (reading ? reading(opening) : Promise.resolve(stored))
    }
  },
  platform: 'darwin',
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  dispatchEvent: () => true
});
vi.stubGlobal('requestAnimationFrame', (f: () => void) => setTimeout(f, 0));

interface Desc {
  ctx: string;
  node: string;
  items: string;
  bind?: string;
}
interface Draft {
  view: string;
  label: string;
  ref: ElementRef;
  desc: Desc;
  code?: unknown;
  revision: number;
  target: string;
  base: unknown;
  value: string | RichText;
  rich?: unknown;
  text: string;
  wordsOnly?: true;
}
interface Offer {
  id: string;
  seq: number;
  opening: string;
  draft: Draft;
}
interface EditorState {
  snapshot: ProjectSnapshot | null;
  pageId: string | null;
  selection: ElementRef | null;
  heldEdits: Array<{ id: number; kept?: { id: string; seq: number }; save?: string }>;
  canvasDrafts: Offer[];
  canvasRestore: { id: string; opening: string; seen: string } | null;
}
type Check = { kind: 'same' } | { kind: 'changed'; current: string } | { kind: 'gone' } | { kind: 'saved' };
interface Drafts {
  keepsCanvasText: (s?: EditorState) => boolean;
  canvasDraftBase: (s: EditorState, edit: { ref: ElementRef; desc: Desc; code?: unknown }) => Omit<Draft, 'value' | 'text'> | null;
  checkCanvasDraft: (snapshot: ProjectSnapshot, d: Draft) => Check;
  keepCanvasDraft: (opening: string, id: string, d: Draft) => number;
  canvasDraftCommitted: (opening: string, id: string, result: 'restore' | void) => void;
  dropCanvasDraft: (opening: string, id: string) => void;
  dropUnsavedCanvasDrafts: (since: number) => void;
  refusalMark: () => number;
  canvasDraftRefused: (opening: string, id: string) => void;
  setLiveCanvasDrafts: (read: () => ReadonlySet<string>) => () => void;
  releaseCanvasDrafts: (ids: string[]) => void;
  takeCanvasDraftOffer: (id: string) => void;
  loadCanvasDrafts: (opening: string) => Promise<void>;
  canRestoreCanvasDraft: (s: EditorState, o: Offer) => boolean;
  restoreCanvasDraft: (id: string) => void;
  restoreSeen: (s: EditorState, o: Offer) => string;
  discardCanvasDraft: (id: string) => void;
  resetCanvasDraftsForTests: () => void;
}
const load = (path: string) => import(/* @vite-ignore */ path);
const store = (await load('../../src/renderer/src/store')) as {
  getState: () => EditorState;
  setState: (p: Partial<EditorState> & Record<string, unknown>) => void;
};
const drafts = (await load('../../src/renderer/src/lib/canvas-drafts')) as Drafts;
const model = (await load('../../src/shared/model')) as typeof import('../../src/shared/model');

/** The heading a code placement marks on a page of the starter, typed over as its property. */
function markedHeading(s: ProjectState) {
  for (const page of Object.values(s.pages))
    for (const n of Object.values(page.nodes)) {
      if (n.kind !== 'instance' || typeof n.props.heading !== 'string') continue;
      const desc = { ctx: `page:${page.id}`, node: n.id, items: '', bind: 'heading' };
      const code = model.codeTextTarget(s, desc);
      if (!code) continue;
      const ref: ElementRef = { owner: { kind: 'page', id: page.id }, instancePath: [], nodeId: n.id };
      return { pageId: page.id, inst: n as InstanceNode, desc, code, ref };
    }
  throw new Error('No marked heading in the starter');
}

const snap = (state: ProjectState, revision = 1, extra: Partial<ProjectSnapshot> = {}) =>
  ({ state, revision, workspaceKey: '/p#1', readOnly: null, ...extra }) as unknown as ProjectSnapshot;
const withProp = (s: ProjectState, at: ReturnType<typeof markedHeading>, value: unknown) => {
  const next = structuredClone(s);
  (next.pages[at.pageId].nodes[at.inst.id] as InstanceNode).props.heading = value;
  return next;
};
const flush = () => new Promise((r) => setTimeout(r, 0));

let base: ProjectState;
let at: ReturnType<typeof markedHeading>;
beforeEach(async () => {
  base = createStarterState('business', 'Test Studio', false);
  at = markedHeading(base);
  stored = [];
  reading = null;
  drafts.resetCanvasDraftsForTests();
  store.setState({
    snapshot: snap(base),
    pageId: at.pageId,
    selection: null,
    definitionMode: null,
    templateMode: null,
    heldEdits: [],
    canvasDrafts: [],
    canvasRestore: null
  });
  // The opening's own read of what was kept (nothing) has answered.
  await flush();
  kept.length = 0;
  dropped.length = 0;
});

const typed = (text = 'Typed before the crash') => {
  const b = drafts.canvasDraftBase(store.getState(), { ref: at.ref, desc: at.desc, code: at.code })!;
  expect(b).not.toBeNull();
  return { ...b, value: text, text } as Draft;
};

describe('what a kept canvas draft finds when it comes back', () => {
  it('is kept with the view, the field it writes, and what that field held and the revision when typing began', () => {
    store.setState({ snapshot: snap(base, 7) });
    const d = typed();
    expect(d.view).toBe(`page:${at.pageId}`);
    expect(d.ref).toEqual(at.ref);
    expect(d.desc).toEqual(at.desc);
    expect(d.code).toEqual(at.code);
    expect(JSON.parse(d.target)).toEqual(['code', at.code.owner, at.code.nodeId, 'heading', null, null, false]);
    expect(d.base).toBe(at.inst.props.heading);
    expect(d.revision).toBe(7);
    expect(d.label).toMatch(/^Edit /);
  });

  it('finds its element as it was, the text saved already, changed words, or the element gone', () => {
    const d = typed();
    expect(drafts.checkCanvasDraft(snap(base, 5), d)).toEqual({ kind: 'same' });
    expect(drafts.checkCanvasDraft(snap(withProp(base, at, 'Typed before the crash')), d)).toEqual({ kind: 'saved' });
    expect(drafts.checkCanvasDraft(snap(withProp(base, at, 'Changed by the AI')), d)).toEqual({
      kind: 'changed',
      current: 'Changed by the AI'
    });
    const removed = structuredClone(base);
    delete removed.pages[at.pageId].nodes[at.inst.id];
    expect(drafts.checkCanvasDraft(snap(removed), d)).toEqual({ kind: 'gone' });
  });

  it('counts its element as changed when it now writes another field, even one showing the kept words', () => {
    // A page's own text, typed over as its text, that becomes a button whose label is just what was typed.
    const own = structuredClone(base);
    own.pages[at.pageId].nodes.t_kept = { id: 't_kept', kind: 'text', tag: 'p', text: 'Our story' } as TextNode;
    store.setState({ snapshot: snap(own) });
    const ref: ElementRef = { owner: { kind: 'page', id: at.pageId }, instancePath: [], nodeId: 't_kept' };
    const b = drafts.canvasDraftBase(store.getState(), { ref, desc: { ctx: `page:${at.pageId}`, node: 't_kept', items: '' } })!;
    expect(b.base).toBe('Our story');
    const d = { ...b, value: 'Our longer story', text: 'Our longer story' } as Draft;
    expect(drafts.checkCanvasDraft(snap(own), d)).toEqual({ kind: 'same' });
    const relabelled = structuredClone(own);
    relabelled.pages[at.pageId].nodes.t_kept = { id: 't_kept', kind: 'link', label: 'Our longer story', href: '/' } as never;
    expect(drafts.checkCanvasDraft(snap(relabelled), d)).toEqual({ kind: 'changed', current: 'Our longer story' });
  });

  it('never counts words kept alone as saved: they are not all that was typed', () => {
    const d = { ...typed('Typed before the crash'), wordsOnly: true as const };
    expect(drafts.checkCanvasDraft(snap(withProp(base, at, 'Typed before the crash')), d).kind).toBe('changed');
  });

  it('is kept only for this computer’s own project, open to edit', () => {
    const edit = { ref: at.ref, desc: at.desc, code: at.code };
    expect(drafts.keepsCanvasText(store.getState())).toBe(true);
    expect(drafts.canvasDraftBase(store.getState(), edit)).not.toBeNull();
    store.setState({ snapshot: snap(base, 1, { readOnly: { reason: 'Open elsewhere', canUnlock: true } }) });
    expect(drafts.keepsCanvasText(store.getState())).toBe(false);
    expect(drafts.canvasDraftBase(store.getState(), edit)).toBeNull();
  });
});

describe('keeping and dropping canvas drafts', () => {
  it('keeps each version in turn for its opening, and drops a saved edit up to the version it saved', async () => {
    expect(drafts.keepCanvasDraft('/p#1', 'e1', typed('One'))).toBe(1);
    expect(drafts.keepCanvasDraft('/p#1', 'e1', typed('One two'))).toBe(2);
    drafts.canvasDraftCommitted('/p#1', 'e1', undefined);
    await flush();
    expect(kept.map((k) => [k.opening, k.id, k.kind, k.seq, k.data.text])).toEqual([
      ['/p#1', 'e1', 'canvas-text', 1, 'One'],
      ['/p#1', 'e1', 'canvas-text', 2, 'One two']
    ]);
    expect(dropped).toEqual([{ opening: '/p#1', id: 'e1', upTo: 2 }]);
  });

  it('drops an edit with nothing to write, keeps one refused, and keeps one held until the held edit is saved or discarded', () => {
    // Typed back to the words its field holds: nothing to put back.
    drafts.keepCanvasDraft('/p#1', 'answered', typed(at.inst.props.heading as string));
    drafts.canvasDraftCommitted('/p#1', 'answered', 'restore');
    expect(dropped.map((d) => d.id)).toEqual(['answered']);
    // Refused (longer than its field takes, say): the notice saying so goes with a crash, so the text stays kept.
    drafts.keepCanvasDraft('/p#1', 'refused', typed('Far too long for its field'));
    drafts.canvasDraftCommitted('/p#1', 'refused', 'restore');
    expect(dropped.map((d) => d.id)).toEqual(['answered']);

    drafts.keepCanvasDraft('/p#1', 'held', typed());
    store.setState({ heldEdits: [{ id: 1, kept: { id: 'held', seq: 1 } }] });
    drafts.canvasDraftCommitted('/p#1', 'held', 'restore');
    expect(dropped.map((d) => d.id)).toEqual(['answered']);
    // Another held edit coming or going leaves it kept.
    store.setState({ heldEdits: [{ id: 1, kept: { id: 'held', seq: 1 } }, { id: 2 }] });
    expect(dropped.map((d) => d.id)).toEqual(['answered']);
    store.setState({ heldEdits: [] });
    expect(dropped.at(-1)).toEqual({ opening: '/p#1', id: 'held', upTo: 1 });
  });

  it('drops nothing of a draft that had nothing kept yet, so its first version is still kept', async () => {
    // Typed back to what it was before its first report.
    drafts.dropCanvasDraft('/p#1', 'early');
    expect(dropped).toEqual([{ opening: '/p#1', id: 'early', upTo: 0 }]);
    expect(drafts.keepCanvasDraft('/p#1', 'early', typed())).toBe(1);
  });

  it('drops what held and refused edits kept when the author leaves without it, but not a save reopening finishes', () => {
    drafts.keepCanvasDraft('/p#1', 'waiting', typed());
    drafts.keepCanvasDraft('/p#1', 'finishing', typed());
    drafts.keepCanvasDraft('/p#1', 'other', typed());
    // Refused before the author chose to leave, and told then: not what the leave question names.
    drafts.keepCanvasDraft('/p#1', 'told', typed('Refused a while ago'));
    drafts.canvasDraftCommitted('/p#1', 'told', 'restore');
    const mark = drafts.refusalMark();
    // Refused as leaving saved what was open: on save, or as too large to save.
    drafts.keepCanvasDraft('/p#1', 'refused', typed('Far too long for its field'));
    drafts.canvasDraftCommitted('/p#1', 'refused', 'restore');
    drafts.keepCanvasDraft('/p#1', 'too-large', typed('Pasted far too much'));
    drafts.canvasDraftRefused('/p#1', 'too-large');
    expect(dropped).toEqual([]);
    // Held as its commit was sent, before that commit has answered.
    store.setState({
      heldEdits: [
        { id: 1, kept: { id: 'waiting', seq: 1 } },
        { id: 2, kept: { id: 'finishing', seq: 1 }, save: 'unfinished' }
      ]
    });
    drafts.dropUnsavedCanvasDrafts(mark);
    expect(dropped.map((d) => d.id).sort()).toEqual(['refused', 'too-large', 'waiting']);
  });

  it('keeps rich text too large to keep whole as its words alone, without its links, cut short to fit', async () => {
    const url = `https://example.com/${'p'.repeat(1990)}`;
    const runs = Array.from({ length: 600 }, (_, i) => ({
      text: `w${i} `,
      link: { type: 'url', href: url },
      ...(i % 2 ? { strong: true } : { em: true })
    }));
    const linked = {
      ...typed('Long'),
      value: [{ type: 'p', spans: runs }] as unknown as RichText,
      text: runs.map((r) => `[${r.text}](${url})`).join(''),
      rich: [{ tag: 'p', children: ['x'] }]
    };
    drafts.keepCanvasDraft('/p#1', 'linked', linked);
    await flush();
    const words = kept.at(-1)!.data as unknown as Draft;
    expect(words.wordsOnly).toBe(true);
    expect(words.value).toBe(words.text);
    expect(words.text).toContain('w599');
    expect(words.text).not.toContain('example.com');
    expect(words.rich).toBeUndefined();
    expect(words.base).toBe(at.inst.props.heading);

    const huge = {
      ...typed('Huge'),
      value: [{ type: 'p', spans: [{ text: 'x'.repeat(2_200_000) }] }] as RichText,
      text: 'x'.repeat(2_200_000)
    };
    drafts.keepCanvasDraft('/p#1', 'huge', huge);
    await flush();
    const cut = kept.at(-1)!.data as unknown as Draft;
    expect(cut.wordsOnly).toBe(true);
    expect((cut.text as string).length).toBeGreaterThan(500_000);
    expect(new TextEncoder().encode(JSON.stringify(cut)).length).toBeLessThanOrEqual(2 * 1024 * 1024);
  });
});

describe('offering canvas drafts back', () => {
  const record = (id: string, d: unknown, seq = 3) => ({ id, kind: 'canvas-text', seq, at: 1, data: d });

  it('offers what was kept as the project opens, never another kind’s or a malformed record, dropping what is already saved', async () => {
    stored = [
      record('open', typed('Still typing')),
      record('done', typed('Still typing!')),
      record('broken', { ...typed('Lost shape'), ref: { owner: { kind: 'page', id: at.pageId }, nodeId: at.inst.id } }),
      { id: 'other', kind: 'inspector-text', seq: 1, at: 1, data: typed('Another kind') }
    ];
    store.setState({ snapshot: snap(withProp(base, at, 'Still typing!'), 2, { workspaceKey: '/p#2' }) });
    await flush();
    expect(store.getState().canvasDrafts.map((o) => [o.opening, o.id, o.seq])).toEqual([['/p#2', 'open', 3]]);
    // Up to the version kept on disk.
    expect(dropped).toEqual([{ opening: '/p#2', id: 'done', upTo: 3 }]);
    // Kept on from the version it was offered at.
    expect(drafts.keepCanvasDraft('/p#2', 'open', typed('Still typing more'))).toBe(4);
  });

  it('keeps on offer a draft whose field comes to hold its words, and one found saved while the AI works', async () => {
    drafts.keepCanvasDraft('/p#1', 'offered', typed('Typed again by hand'));
    drafts.releaseCanvasDrafts(['offered']);
    await flush();
    // Its card hides while the field holds it; an AI run undone would bring the field back without it.
    store.setState({ snapshot: snap(withProp(base, at, 'Typed again by hand'), 2) });
    await flush();
    expect(store.getState().canvasDrafts.map((o) => o.id)).toEqual(['offered']);
    expect(dropped).toEqual([]);

    drafts.keepCanvasDraft('/p#1', 'during-ai', typed('Written by the AI too'));
    store.setState({ snapshot: snap(withProp(base, at, 'Written by the AI too'), 3, { aiBusy: true }) });
    drafts.releaseCanvasDrafts(['during-ai']);
    await flush();
    expect(store.getState().canvasDrafts.map((o) => o.id)).toEqual(['offered', 'during-ai']);
    expect(dropped).toEqual([]);
  });

  it('offers nothing read for an opening that has gone, nor a draft still open on the page', async () => {
    let answer!: (v: unknown[]) => void;
    reading = () => new Promise((r) => (answer = r));
    store.setState({ snapshot: snap(base, 1, { workspaceKey: '/p#2' }) });
    reading = null;
    store.setState({ snapshot: snap(base, 1, { workspaceKey: '/p#3' }) });
    answer([record('late', typed())]);
    await flush();
    expect(store.getState().canvasDrafts).toEqual([]);
    expect(dropped).toEqual([]);

    stored = [record('live', typed())];
    const previous = drafts.setLiveCanvasDrafts(() => new Set());
    const close = drafts.setLiveCanvasDrafts(() => new Set(['live']));
    previous();
    await drafts.loadCanvasDrafts('/p#3');
    expect(store.getState().canvasDrafts).toEqual([]);
    close();
    await drafts.loadCanvasDrafts('/p#3');
    expect(store.getState().canvasDrafts.map((o) => o.id)).toEqual(['live']);
  });

  it('offers at once what was kept of an edit the canvas lost, and Discard drops it', async () => {
    drafts.keepCanvasDraft('/p#1', 'lost', typed('Typed then the preview crashed'));
    drafts.releaseCanvasDrafts(['lost', 'never-kept']);
    await flush();
    const offers = store.getState().canvasDrafts;
    expect(offers.map((o) => [o.id, o.seq, o.draft.text])).toEqual([['lost', 1, 'Typed then the preview crashed']]);
    expect(drafts.canRestoreCanvasDraft(store.getState(), offers[0])).toBe(true);
    drafts.discardCanvasDraft('lost');
    expect(store.getState().canvasDrafts).toEqual([]);
    expect(dropped).toEqual([{ opening: '/p#1', id: 'lost', upTo: 1 }]);
  });

  it('holds the project open as unsaved while a draft is on offer, beside the Inspector’s copies, and leaving without it drops it', async () => {
    const pending = (await load('../../src/renderer/src/lib/pending')) as { hasDraft: (key: string) => boolean; RECOVERED_DRAFT: string };
    await load('../../src/renderer/src/lib/draft-recovery');
    const waiting = (drafts as unknown as { waitingCanvasDrafts: (s?: EditorState) => number }).waitingCanvasDrafts;
    expect(pending.hasDraft(pending.RECOVERED_DRAFT)).toBe(false);
    drafts.keepCanvasDraft('/p#1', 'offered', typed('Typed then the editor crashed'));
    drafts.keepCanvasDraft('/p#1', 'saved', typed('Saved after all'));
    drafts.releaseCanvasDrafts(['offered', 'saved']);
    await flush();
    expect(store.getState().canvasDrafts.map((o) => o.id)).toEqual(['offered', 'saved']);
    expect(waiting()).toBe(2);
    expect(pending.hasDraft(pending.RECOVERED_DRAFT)).toBe(true);
    // One its field comes to hold is not the author's to answer any more.
    store.setState({ snapshot: snap(withProp(base, at, 'Saved after all'), 2) });
    expect(waiting()).toBe(1);
    expect(pending.hasDraft(pending.RECOVERED_DRAFT)).toBe(true);
    // Leaving without it, as the question named it: what is on offer goes, on disk too.
    const mark = drafts.refusalMark();
    drafts.dropUnsavedCanvasDrafts(mark);
    expect(dropped.map((d) => d.id).sort()).toEqual(['offered', 'saved']);
    expect(store.getState().canvasDrafts).toEqual([]);
    expect(pending.hasDraft(pending.RECOVERED_DRAFT)).toBe(false);
  });

  it('offers again a draft read from disk, put back and lost again before anything newer was kept', async () => {
    stored = [record('again', typed('Read from disk'), 5)];
    await drafts.loadCanvasDrafts('/p#1');
    drafts.takeCanvasDraftOffer('again');
    expect(store.getState().canvasDrafts).toEqual([]);
    drafts.releaseCanvasDrafts(['again']);
    await flush();
    expect(store.getState().canvasDrafts.map((o) => [o.id, o.seq, o.draft.text])).toEqual([['again', 5, 'Read from disk']]);
  });

  it('puts a draft back on its page, selecting its element, and keeps it from being discarded while it goes back', async () => {
    drafts.keepCanvasDraft('/p#1', 'back', typed());
    drafts.releaseCanvasDrafts(['back']);
    await flush();
    const other = Object.keys(base.pages).find((p) => p !== at.pageId)!;
    store.setState({ pageId: other });
    drafts.restoreCanvasDraft('back');
    const s = store.getState();
    expect(s.pageId).toBe(at.pageId);
    expect(s.selection).toEqual(at.ref);
    expect(JSON.parse(s.canvasRestore!.seen)[0]).toEqual({ kind: 'same' });
    expect(s.canvasRestore).toMatchObject({ id: 'back', opening: '/p#1' });
    // What the canvas checks before it begins the edit: a field changed meanwhile is not what the author chose to put back.
    const chosen = s.canvasDrafts[0];
    expect(drafts.restoreSeen(store.getState(), chosen)).toBe(s.canvasRestore!.seen);
    store.setState({ snapshot: snap(withProp(base, at, 'Changed meanwhile'), 2) });
    expect(drafts.restoreSeen(store.getState(), chosen)).not.toBe(s.canvasRestore!.seen);
    store.setState({ snapshot: snap(base) });
    drafts.discardCanvasDraft('back');
    // Once its edit has begun on the page (the canvas has it open), it is that edit's to keep or discard.
    store.setState({ canvasRestore: null });
    drafts.setLiveCanvasDrafts(() => new Set(['back']));
    drafts.discardCanvasDraft('back');
    expect(dropped).toEqual([]);
    expect(store.getState().canvasDrafts.map((o) => o.id)).toEqual(['back']);
    // Shown in a view other than the one it was typed in, out of sight under a workspace, or kept as its words alone,
    // it is copied instead.
    const offer = store.getState().canvasDrafts[0];
    expect(drafts.canRestoreCanvasDraft({ ...s, workspace: 'site' } as EditorState, offer)).toBe(false);
    expect(drafts.canRestoreCanvasDraft(s, { ...offer, draft: { ...offer.draft, view: 'component:c_1' } })).toBe(false);
    expect(drafts.canRestoreCanvasDraft(s, { ...offer, draft: { ...offer.draft, wordsOnly: true } })).toBe(false);
  });

  it('counts an element that writes another field as changed before its edit begins, even showing the same words', () => {
    const own = structuredClone(base);
    own.pages[at.pageId].nodes.t_kept = { id: 't_kept', kind: 'text', tag: 'p', text: 'Our story' } as TextNode;
    store.setState({ snapshot: snap(own) });
    const ref: ElementRef = { owner: { kind: 'page', id: at.pageId }, instancePath: [], nodeId: 't_kept' };
    const b = drafts.canvasDraftBase(store.getState(), { ref, desc: { ctx: `page:${at.pageId}`, node: 't_kept', items: '' } })!;
    const offer: Offer = { id: 'rebound', seq: 1, opening: '/p#1', draft: { ...b, value: 'Our longer story', text: 'Our longer story' } };
    // Its label as a button, then its words as rich text: changed either way, and to the same words.
    const asLink = structuredClone(own);
    asLink.pages[at.pageId].nodes.t_kept = { id: 't_kept', kind: 'link', label: 'Now this', href: '/' } as never;
    store.setState({ snapshot: snap(asLink) });
    const chosen = drafts.restoreSeen(store.getState(), offer);
    const asRich = structuredClone(own);
    asRich.pages[at.pageId].nodes.t_kept = {
      id: 't_kept',
      kind: 'text',
      tag: 'p',
      rich: true,
      text: [{ type: 'p', spans: [{ text: 'Now this' }] }]
    } as unknown as TextNode;
    store.setState({ snapshot: snap(asRich) });
    expect(drafts.checkCanvasDraft(snap(asRich), offer.draft)).toEqual(JSON.parse(chosen)[0]);
    expect(drafts.restoreSeen(store.getState(), offer)).not.toBe(chosen);
  });

  it('puts rich text back only while its links still go where they went when it was typed', async () => {
    // Two pages other than the one typed on, neither the home page.
    const [target, other] = Object.values(base.pages).filter((p) => p.id !== at.pageId && p.route !== '/');
    const own = structuredClone(base);
    own.pages[at.pageId].nodes.t_rich = {
      id: 't_rich',
      kind: 'text',
      tag: 'div',
      rich: true,
      text: [{ type: 'p', spans: [{ text: 'Was here' }] }]
    } as unknown as TextNode;
    store.setState({ snapshot: snap(own) });
    // As the page copied it while it was typed, and as the editor read that copy.
    const copy = [{ tag: 'p', children: ['See ', { tag: 'a', href: target.route, children: ['our page'] }] }];
    const blocks = blocksFromDom(richDom(copy)!, own.pages, undefined, collectionIndexRoutes(own), linkRoutes(own)).blocks;
    expect(JSON.stringify(blocks)).toContain(target.id);
    const ref: ElementRef = { owner: { kind: 'page', id: at.pageId }, instancePath: [], nodeId: 't_rich' };
    const b = drafts.canvasDraftBase(store.getState(), { ref, desc: { ctx: `page:${at.pageId}`, node: 't_rich', items: '' } })!;
    const offer: Offer = { id: 'rich', seq: 1, opening: '/p#1', draft: { ...b, value: blocks, rich: copy, text: 'See our page' } };
    expect(drafts.canRestoreCanvasDraft(store.getState(), offer)).toBe(true);
    expect(drafts.canRestoreCanvasDraft(store.getState(), { ...offer, draft: { ...offer.draft, rich: undefined } })).toBe(false);
    // The page it linked to moved, and another took its address: the copy would now link there.
    const moved = structuredClone(own);
    moved.pages[other.id].route = target.route;
    moved.pages[target.id].route = `${target.route.replace(/\/$/, '')}-moved/`;
    store.setState({ snapshot: snap(moved) });
    expect(drafts.checkCanvasDraft(snap(moved), offer.draft).kind).toBe('same');
    expect(drafts.canRestoreCanvasDraft(store.getState(), offer)).toBe(false);
  });
});
