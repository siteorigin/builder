import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ComponentDefinition, ElementRef, InstanceNode, OwnerRef, ProjectState } from '@shared/types';
import type { ProjectSnapshot } from '@shared/api';
import { createStarterState } from '@catalogue/starters';
import { findTheme } from '@catalogue/index';
import { P, item, prop, type ComponentSpec } from '@catalogue/dsl';
import { makeInstance } from '@engine/install';
import { codePartField } from '@generator/code-part-field';
import { generateProject } from '@generator/index';
import { FOUNDATION_AUTHOR } from './fixtures/packs';
import { ProjectSession } from '../../src/main/project/session';

/*
 * Deleting one optional part of a placed section from the canvas (#3356): what it empties, what it refuses and why, and
 * the code component markup it reads to know the part goes.
 */

let session: ProjectSession;
/** Each test's own opening of its project: what this window saved in one never counts as its own in the next. */
let opening = 'opening#parts';
let openings = 0;
const bridge = {
  project: {
    apply: (batch: Parameters<ProjectSession['apply']>[0], opts: { label?: string } = {}) =>
      session.apply(batch, { label: opts.label ?? 'Edit', source: 'user' }).then(refresh),
    undo: () => session.undo().then(refresh),
    snapshot: async () => ({
      state: session.state,
      revision: session.revision,
      history: session.historyInfo(),
      workspaceKey: opening,
      aiBusy: false,
      dir: 'project'
    }),
    saveLocalState: async () => {}
  },
  ai: { stop: async () => {} },
  platform: 'darwin'
};
vi.stubGlobal('window', { builder: bridge });

interface EditorState {
  snapshot: ProjectSnapshot | null;
  selection: ElementRef | null;
  layerSet: unknown;
  pageId: string | null;
  definitionMode: unknown;
  mode: string;
  toasts: Array<{ text: string; kind: string; action?: unknown }>;
}
const load = (path: string) => import(/* @vite-ignore */ path);
const store = (await load('../../src/renderer/src/store')) as {
  getState: () => EditorState;
  setState: (p: Partial<EditorState>) => void;
  commitDraft: <T>(base: ProjectSnapshot | null, commit: () => T, text?: string | null) => T;
};
const actions = (await load('../../src/renderer/src/lib/actions')) as {
  deleteLayers: () => Promise<void>;
  deletePart: (ref: ElementRef, offer?: { seen: string; revision: number } | null) => Promise<void>;
  commitText: (ref: ElementRef, text: string, snapshot?: ProjectSnapshot | null) => Promise<'restore' | void>;
};
const remote = (await load('@shared/remote-snapshot')) as { remoteOpening: (joinId: string) => string };
const parts = (await load('../../src/renderer/src/lib/part-delete')) as {
  partDeletable: (s: EditorState, ref: ElementRef) => string | null;
  partOffer: (s: EditorState, ref: ElementRef) => { seen: string; revision: number } | null;
  sameField: (a: string, b: string) => boolean;
  partDelete: (s: EditorState, ref: ElementRef) => { why?: string } | null;
};

function refresh<T>(r: T): T {
  store.setState({
    snapshot: {
      state: session.state,
      revision: session.revision,
      history: session.historyInfo(),
      workspaceKey: opening,
      aiBusy: false,
      dir: 'project'
    } as unknown as ProjectSnapshot
  });
  return r;
}

/** A design with an optional text, a button, rows with optional fields, and parts no one property takes away. */
function cardDesign(): ComponentDefinition {
  const spec: ComponentSpec = {
    componentId: 'test.cards',
    name: 'Cards',
    category: 'content',
    tags: [],
    icon: 'sparkles',
    description: '',
    properties: {
      eyebrow: P.str('Eyebrow', 'Kind words'),
      heading: P.str('Heading', 'What clients say'),
      bare: P.str('Tagline', 'Always here'),
      badge: P.str('Badge', 'New'),
      note: P.str('Note', 'Beside the badge'),
      offer: P.str('Offer', 'Half price'),
      stamp: P.str('Stamp', 'Verified'),
      twice: P.str('Twice', 'Shown twice'),
      cta: P.str('Button label', 'Book'),
      ctaLink: P.link('Button link', { type: 'url', target: 'https://example.com' }),
      items: P.list(
        'Testimonials',
        'Testimonial',
        { quote: P.str('Quote', 'Words', { required: true } as never), role: P.str('Role', 'Owner') },
        [
          { quote: 'One', role: 'Owner' },
          { quote: 'Two', role: 'Baker' }
        ]
      )
    },
    parts: {
      role: { nodeId: 'role', label: 'Subtitle', styleControls: [] },
      eyebrow: { nodeId: 'eyebrow', label: 'Kicker', styleControls: [] }
    },
    build: (b) =>
      b.el('root', 'section', {}, [
        b.el('kicker', 'div', { when: prop('eyebrow') }, [b.text('eyebrow', 'p', prop('eyebrow'))]),
        b.text('heading', 'h2', prop('heading'), { when: prop('heading') }),
        b.text('bare', 'p', prop('bare')),
        b.text('badge', 'p', prop('badge'), { when: prop('badge') }),
        b.text('note', 'p', prop('note'), { when: prop('badge') }),
        b.text('offer', 'p', prop('offer'), { when: prop('offer') }),
        b.text('soon', 'p', 'Offers soon', { unless: { ref: prop('offer'), ne: '' } as never }),
        b.text('twice', 'p', prop('twice'), { when: prop('twice') }),
        b.text('again', 'h3', prop('twice')),
        b.link('cta', prop('ctaLink'), prop('cta'), 'primary', { when: prop('cta') }),
        b.text('fixed', 'p', 'Written in the design'),
        b.repeat('rows', 'items', [
          b.el('row', 'article', {}, [
            b.text('quote', 'blockquote', item('quote')),
            b.text('role', 'span', item('role'), { when: item('role') }),
            b.text('stamp', 'small', prop('stamp'), { when: prop('stamp') })
          ])
        ])
      ])
  };
  return { ...FOUNDATION_AUTHOR.managed(spec), owner: 'project' as const };
}

let placed: Record<'cards' | 'quotes' | 'hero' | 'pages', InstanceNode>;
function project(): ProjectState {
  const s = createStarterState('blank', 'Parts', false);
  const cards = cardDesign();
  s.components[cards.id] = cards;
  const foundation = (id: string) => {
    const def = structuredClone(findTheme('foundation')!.components.find((c) => c.componentId === id)!);
    s.components[def.id] = def;
    return def;
  };
  const pages = foundation('content.pages');
  const card = {
    id: 'card-1',
    pageLink: { type: 'page', target: s.site.homePageId },
    title: 'Home',
    description: 'Own words',
    image: { assetId: null, alt: '' },
    group: ''
  };
  placed = {
    pages: makeInstance(pages, { items: [card, { ...card, id: 'card-2', pageLink: { type: 'url', target: 'https://example.com' } }] }),
    cards: makeInstance(cards, { eyebrow: 'Kind words from us' }),
    quotes: makeInstance(foundation('testimonials.grid'), { heading: 'What they say' }),
    hero: makeInstance(foundation('hero.centered'), {
      eyebrow: 'Studio',
      primaryLabel: 'Book',
      heading: 'Rooms that work',
      primaryLink: { type: 'url', target: 'https://example.com' }
    })
  };
  const page = s.pages[s.site.homePageId];
  for (const n of Object.values(placed)) {
    page.nodes[n.id] = n;
    page.rootIds.push(n.id);
  }
  return s;
}

const dirs: string[] = [];
beforeEach(async () => {
  opening = `opening#parts-${++openings}`;
  const dir = mkdtempSync(join(tmpdir(), 'so-part-delete-'));
  dirs.push(dir);
  session = await ProjectSession.create(dir, project());
  store.setState({
    toasts: [],
    selection: null,
    layerSet: null,
    pageId: session.state.site.homePageId,
    definitionMode: null,
    mode: 'edit'
  });
  refresh(null);
});
afterEach(async () => {
  await session.close();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

const home = (): OwnerRef => ({ kind: 'page', id: session.state.site.homePageId });
const nodeOf = (k: keyof typeof placed) => session.state.pages[session.state.site.homePageId].nodes[placed[k].id] as InstanceNode;
const defOf = (k: keyof typeof placed) => session.state.components[placed[k].definitionId];
const part = (k: keyof typeof placed, nodeId: string, itemIndex?: number): ElementRef => {
  const code = defOf(k).kind === 'code';
  const items = nodeOf(k).props.items as Array<{ id: string }>;
  return {
    owner: home(),
    instancePath: [placed[k].id],
    nodeId: code ? defOf(k).parts[nodeId].nodeId : nodeId,
    ...(Object.hasOwn(defOf(k).parts, nodeId) ? { partId: nodeId } : {}),
    ...(itemIndex !== undefined ? { itemPath: [items[itemIndex].id] } : {})
  };
};
const lastToast = () => store.getState().toasts.at(-1);
const offered = (ref: ElementRef) => parts.partDeletable(store.getState(), ref) !== null;
/** ⌫ on a selected part. */
async function backspace(ref: ElementRef) {
  store.setState({ selection: ref });
  await actions.deleteLayers();
}
/** Nothing is written, and the reason is said. */
async function refused(ref: ElementRef, why: RegExp) {
  expect(offered(ref)).toBe(false);
  const before = session.revision;
  store.setState({ toasts: [] });
  await backspace(ref);
  expect(session.revision).toBe(before);
  expect(lastToast()?.text).toMatch(why);
}

describe('deleting an optional part of a placed section (#3356)', () => {
  it('empties the property, as one change Undo takes back, and selects the section', async () => {
    const ref = part('cards', 'eyebrow');
    expect(offered(ref)).toBe(true);
    const entries = session.historyInfo().entries.length;
    await backspace(ref);
    // Empty, not reset: the component's own default would come back.
    expect(nodeOf('cards').props.eyebrow).toBe('');
    expect(session.historyInfo().entries).toHaveLength(entries + 1);
    expect(session.historyInfo().entries.at(-1)?.label).toBe('Delete Kicker on Home');
    expect(lastToast()).toMatchObject({ kind: 'info', text: 'Deleted Kicker' });
    expect(store.getState().selection).toEqual({ owner: home(), instancePath: [], nodeId: placed.cards.id });
    expect(offered(ref)).toBe(false);
    await session.undo();
    refresh(null);
    expect(nodeOf('cards').props.eyebrow).toBe('Kind words from us');
  });

  it('leaves the part out of the exported site', async () => {
    const page = () =>
      [...generateProject(session.state)]
        .filter(([p]) => p.endsWith('+page.svelte'))
        .map(([, s]) => s)
        .join('\n');
    expect(page()).toContain('Kind words from us');
    await backspace(part('cards', 'eyebrow'));
    expect(page()).not.toContain('Kind words from us');
  });

  it('takes a button by its label, and keeps its link for when it is filled in again', async () => {
    await backspace(part('cards', 'cta'));
    expect(nodeOf('cards').props.cta).toBe('');
    expect(nodeOf('cards').props).not.toHaveProperty('ctaLink');
    // A value the placement never had of its own is gone again after Undo: it follows the component's default.
    await session.undo();
    refresh(null);
    expect(nodeOf('cards').props).not.toHaveProperty('cta');
  });

  it('takes one list item’s field alone, and names the row in History', async () => {
    const ref = part('cards', 'role', 1);
    expect(offered(ref)).toBe(true);
    await backspace(ref);
    expect((nodeOf('cards').props.items as Array<{ role: string }>).map((i) => i.role)).toEqual(['Owner', '']);
    expect(session.historyInfo().entries.at(-1)?.label).toMatch(/^Delete Subtitle of “Two” in Testimonials/);
    // Without the row it is in, it would be every row's.
    await refused(part('cards', 'role'), /once for each testimonial/);
  });

  it('says why a required property’s part, and one that is the design’s, stay', async () => {
    await refused(part('cards', 'quote', 0), /^Quote is required/);
    await refused(part('quotes', 'quote', 1), /^Quote is required/);
    await refused(part('cards', 'fixed'), /part of the component’s design/);
    // Shown whatever the property holds: emptied, it would leave an empty element.
    await refused(part('cards', 'bare'), /part of the component’s design/);
    // The note beside it would go with the badge.
    await refused(part('cards', 'badge'), /part of the component’s design/);
    // Emptied, the first would bring in another paragraph, and the second take a heading's words.
    await refused(part('cards', 'offer'), /part of the component’s design/);
    await refused(part('cards', 'twice'), /part of the component’s design/);
    await refused(part('quotes', 'grid'), /part of the component’s design, so it can’t be deleted here\.$/);
    // One property of the section, shown in every row: it would go from all of them.
    await refused(part('cards', 'stamp', 0), /part of the component’s design/);
    // Required whichever quote is meant.
    await refused(part('quotes', 'quote'), /^Quote is required/);
  });

  it('takes a theme’s code component’s part, which has no element in the project', async () => {
    for (const [k, id, name] of [
      ['quotes', 'heading', 'heading'],
      ['hero', 'eyebrow', 'eyebrow'],
      ['hero', 'action', 'primaryLabel']
    ] as const) {
      expect(nodeOf(k).props[name]).toBeTruthy();
      expect(offered(part(k, id))).toBe(true);
      await backspace(part(k, id));
      expect(nodeOf(k).props[name]).toBe('');
    }
  });

  it('refuses a part that changed since its menu opened, and plans again when only something else did', async () => {
    const ref = part('cards', 'heading');
    const seen = parts.partOffer(store.getState(), ref);
    await session.apply(
      { operations: [{ type: 'instance.setProp', owner: home(), nodeId: placed.cards.id, prop: 'heading', value: 'New words' }] },
      { label: 'Edit', source: 'user' }
    );
    refresh(null);
    await actions.deletePart(ref, seen);
    expect(nodeOf('cards').props.heading).toBe('New words');
    expect(lastToast()?.text).toMatch(/changed before it could be deleted/);
    // This window is a save behind: another section's edit landed meanwhile.
    await session.apply(
      { operations: [{ type: 'instance.setProp', owner: home(), nodeId: placed.hero.id, prop: 'eyebrow', value: 'Other' }] },
      { label: 'Edit', source: 'user' }
    );
    await actions.deletePart(ref);
    expect(nodeOf('cards').props.heading).toBe('');
    expect(nodeOf('hero').props.eyebrow).toBe('Other');
  });

  it('deletes a part whose own inline edit lands as its menu is chosen, which one Undo brings back as typed (#4099)', async () => {
    const ref = part('cards', 'heading');
    // Typing began on the page, and the menu offered Delete before the canvas handed the text back.
    const base = store.getState().snapshot;
    const offer = parts.partOffer(store.getState(), ref);
    // Handed back as the canvas lost focus to the menu: the author's own edit.
    await store.commitDraft(base, () => actions.commitText(ref, 'Typed on the page', base), 'Typed on the page');
    expect(nodeOf('cards').props.heading).toBe('Typed on the page');
    store.setState({ toasts: [] });
    const entries = session.historyInfo().entries.length;
    await actions.deletePart(ref, offer);
    expect(lastToast()).toMatchObject({ kind: 'info', text: expect.stringMatching(/^Deleted Heading/) });
    expect(nodeOf('cards').props.heading).toBe('');
    expect(session.historyInfo().entries).toHaveLength(entries + 1);
    await session.undo();
    refresh(null);
    expect(nodeOf('cards').props.heading).toBe('Typed on the page');
  });

  it('saves the author’s own text still on its way before the part goes, so one Undo brings it back as typed (#4099)', async () => {
    const ref = part('cards', 'heading');
    const base = store.getState().snapshot;
    const offer = parts.partOffer(store.getState(), ref);
    // The text handed back is still on its way to the project as Delete is chosen.
    const apply = bridge.project.apply;
    const sent: string[] = [];
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    bridge.project.apply = async (batch, opts = {}) => {
      sent.push(opts.label ?? '');
      if (sent.length === 1) await held;
      return apply(batch, opts);
    };
    try {
      const typed = store.commitDraft(base, () => actions.commitText(ref, 'Typed on the page', base), 'Typed on the page');
      const deleted = actions.deletePart(ref, offer);
      await new Promise((r) => setTimeout(r, 20));
      // Nothing is deleted before the text lands.
      expect(sent).toHaveLength(1);
      // The placement still shows the component's own heading: it has none of its own yet.
      expect(nodeOf('cards').props).not.toHaveProperty('heading');
      release();
      await Promise.all([typed, deleted]);
    } finally {
      release();
      bridge.project.apply = apply;
    }
    expect(sent).toHaveLength(2);
    expect(sent[1]).toMatch(/^Delete Heading/);
    expect(nodeOf('cards').props.heading).toBe('');
    expect(lastToast()).toMatchObject({ kind: 'info', text: expect.stringMatching(/^Deleted Heading/) });
    await session.undo();
    refresh(null);
    expect(nodeOf('cards').props.heading).toBe('Typed on the page');
  });

  it('waits for the author’s own text the project shows already to be answered, however long that takes (#4099)', async () => {
    const ref = part('cards', 'heading');
    const base = store.getState().snapshot;
    const offer = parts.partOffer(store.getState(), ref);
    // The project shows the text typed, and its answer is slow to come back: longer than an edit waits for earlier ones
    // (1.5 seconds).
    const apply = bridge.project.apply;
    const sent: string[] = [];
    let release!: () => void;
    const answered = new Promise<void>((r) => (release = r));
    bridge.project.apply = async (batch, opts = {}) => {
      sent.push(opts.label ?? '');
      const r = await apply(batch, opts);
      if (sent.length === 1) await answered;
      return r;
    };
    store.setState({ toasts: [] });
    try {
      const typed = store.commitDraft(base, () => actions.commitText(ref, 'Typed on the page', base), 'Typed on the page');
      const deleted = actions.deletePart(ref, offer);
      await new Promise((r) => setTimeout(r, 1700));
      expect(nodeOf('cards').props.heading).toBe('Typed on the page');
      // Neither deleted nor refused yet.
      expect(sent).toHaveLength(1);
      expect(store.getState().toasts).toEqual([]);
      release();
      await Promise.all([typed, deleted]);
    } finally {
      release();
      bridge.project.apply = apply;
    }
    expect(nodeOf('cards').props.heading).toBe('');
    expect(lastToast()).toMatchObject({ kind: 'info', text: expect.stringMatching(/^Deleted Heading/) });
    await session.undo();
    refresh(null);
    expect(nodeOf('cards').props.heading).toBe('Typed on the page');
  });

  it('waits for the author’s own text held up behind an earlier save of theirs, however long that takes (#4099)', async () => {
    const ref = part('cards', 'heading');
    const offer = parts.partOffer(store.getState(), ref);
    // Another field left just before, whose save is slow to be answered: the text typed on the canvas waits its turn.
    const apply = bridge.project.apply;
    const sent: string[] = [];
    let release!: () => void;
    const answered = new Promise<void>((r) => (release = r));
    bridge.project.apply = async (batch, opts = {}) => {
      sent.push(opts.label ?? '');
      const r = await apply(batch, opts);
      if (sent.length === 1) await answered;
      return r;
    };
    try {
      const eyebrow = part('cards', 'eyebrow');
      const first = store.getState().snapshot;
      const before = store.commitDraft(first, () => actions.commitText(eyebrow, 'Left just before', first), 'Left just before');
      const base = store.getState().snapshot;
      const typed = store.commitDraft(base, () => actions.commitText(ref, 'Typed on the page', base), 'Typed on the page');
      const deleted = actions.deletePart(ref, offer);
      await new Promise((r) => setTimeout(r, 1700));
      // The text is still waiting its turn, and nothing has gone ahead of it.
      expect(sent).toHaveLength(1);
      // The placement still shows the component's own heading: it has none of its own yet.
      expect(nodeOf('cards').props).not.toHaveProperty('heading');
      release();
      await Promise.all([before, typed, deleted]);
    } finally {
      release();
      bridge.project.apply = apply;
    }
    expect(sent).toHaveLength(3);
    expect(sent[2]).toMatch(/^Delete Heading/);
    expect(nodeOf('cards').props.heading).toBe('');
    await session.undo();
    refresh(null);
    expect(nodeOf('cards').props.heading).toBe('Typed on the page');
  });

  it('holds to what was offered from the revision it was offered at, whatever came before (#4099)', async () => {
    const ref = part('cards', 'heading');
    // Another window's change, before the menu opened: the author saw it.
    await session.apply(
      { operations: [{ type: 'instance.setProp', owner: home(), nodeId: placed.hero.id, prop: 'eyebrow', value: 'Seen first' }] },
      { label: 'Edit', source: 'user' }
    );
    refresh(null);
    const base = store.getState().snapshot;
    const offer = parts.partOffer(store.getState(), ref);
    await store.commitDraft(base, () => actions.commitText(ref, 'Typed on the page', base), 'Typed on the page');
    await actions.deletePart(ref, offer);
    expect(nodeOf('cards').props.heading).toBe('');
  });

  it('refuses a part someone else changed, even when the author saved something else after (#4099)', async () => {
    const ref = part('cards', 'heading');
    const offer = parts.partOffer(store.getState(), ref);
    await session.apply(
      { operations: [{ type: 'instance.setProp', owner: home(), nodeId: placed.cards.id, prop: 'heading', value: 'From elsewhere' }] },
      { label: 'Edit', source: 'user' }
    );
    refresh(null);
    // The author's own save of another field is the latest change, not the only one.
    const eyebrow = part('cards', 'eyebrow');
    const base = store.getState().snapshot;
    await store.commitDraft(base, () => actions.commitText(eyebrow, 'Typed elsewhere', base), 'Typed elsewhere');
    expect(nodeOf('cards').props.eyebrow).toBe('Typed elsewhere');
    await actions.deletePart(ref, offer);
    expect(nodeOf('cards').props.heading).toBe('From elsewhere');
    expect(lastToast()?.text).toMatch(/changed before it could be deleted/);
  });

  it('plans again on what the author last saw once their own text has landed (#4099)', async () => {
    const ref = part('cards', 'heading');
    const base = store.getState().snapshot;
    const offer = parts.partOffer(store.getState(), ref);
    await store.commitDraft(base, () => actions.commitText(ref, 'Typed on the page', base), 'Typed on the page');
    // Another window's change to another section reaches the project just ahead of the deletion: it is planned again.
    const apply = bridge.project.apply;
    const sent: string[] = [];
    bridge.project.apply = async (batch, opts = {}) => {
      sent.push(opts.label ?? '');
      if (sent.length === 1)
        await session.apply(
          { operations: [{ type: 'instance.setProp', owner: home(), nodeId: placed.hero.id, prop: 'eyebrow', value: 'Other' }] },
          { label: 'Edit', source: 'user' }
        );
      return apply(batch, opts);
    };
    try {
      await actions.deletePart(ref, offer);
    } finally {
      bridge.project.apply = apply;
    }
    expect(sent).toHaveLength(2);
    expect(nodeOf('cards').props.heading).toBe('');
    expect(nodeOf('hero').props.eyebrow).toBe('Other');
  });

  it('keeps an offer to one field, whatever the same part shows after (#4099)', async () => {
    const seen = (ref: ElementRef) => parts.partDeletable(store.getState(), ref)!;
    const heading = seen(part('cards', 'heading'));
    const rows = [seen(part('cards', 'role', 0)), seen(part('cards', 'role', 1))];
    const base = store.getState().snapshot;
    await store.commitDraft(base, () => actions.commitText(part('cards', 'heading'), 'Typed on the page', base), 'Typed on the page');
    expect(parts.sameField(heading, seen(part('cards', 'heading')))).toBe(true);
    expect(parts.sameField(heading, seen(part('cards', 'eyebrow')))).toBe(false);
    // The same field of another row of the same list is another field.
    expect(parts.sameField(rows[0], rows[1])).toBe(false);
  });

  it('still refuses a part changed by someone else after its own inline edit landed (#4099)', async () => {
    const ref = part('cards', 'heading');
    const base = store.getState().snapshot;
    const seen = parts.partOffer(store.getState(), ref);
    await store.commitDraft(base, () => actions.commitText(ref, 'Typed on the page', base), 'Typed on the page');
    expect(nodeOf('cards').props.heading).toBe('Typed on the page');
    // Another window, or the file saved outside the app, changes it after: never this window's own.
    await session.apply(
      { operations: [{ type: 'instance.setProp', owner: home(), nodeId: placed.cards.id, prop: 'heading', value: 'From elsewhere' }] },
      { label: 'Edit', source: 'user' }
    );
    refresh(null);
    await actions.deletePart(ref, seen);
    expect(nodeOf('cards').props.heading).toBe('From elsewhere');
    expect(lastToast()?.text).toMatch(/changed before it could be deleted/);
  });

  it('leaves a card’s picture and words that follow its linked page, whatever that page has for them now', async () => {
    const ref = part('pages', 'cardImage', 0);
    // The home page has no sharing image yet, and the card would show one it is given later.
    await refused(ref, /linked page/);
    // A card linked to an address follows no page: its field is only its own.
    await refused(part('pages', 'cardImage', 1), /already empty/);
  });

  it('is held back by a lock, Content mode and a read-only project, saying why', async () => {
    const ref = part('cards', 'heading');
    const snap = store.getState().snapshot!;
    store.setState({ snapshot: { ...snap, readOnly: { reason: 'Opened read-only' } } as unknown as ProjectSnapshot });
    await refused(ref, /^Opened read-only$/);
    store.setState({
      snapshot: {
        ...snap,
        readOnly: { reason: 'Copy only', copyOnly: { props: { [placed.cards.definitionId]: ['heading'] } } }
      } as unknown as ProjectSnapshot
    });
    await refused(ref, /^Copy only$/);
    store.setState({
      snapshot: { ...snap, state: { ...snap.state, manifest: { ...snap.state.manifest, editingMode: 'content' } } } as ProjectSnapshot
    });
    await refused(ref, /Content mode protects/);
    refresh(null);
    await session.apply(
      { operations: [{ type: 'node.setLocked', owner: home(), nodeId: placed.cards.id, locked: true }] },
      { label: 'Lock', source: 'user' }
    );
    refresh(null);
    await refused(ref, /is locked/);
  });

  it('is offered to a live session’s collaborator and to no other role', async () => {
    const ref = part('cards', 'heading');
    const as = (role: string) =>
      store.setState({
        remote: { phase: 'admitted', joinId: 'j1', role },
        snapshot: { ...store.getState().snapshot!, workspaceKey: remote.remoteOpening('j1') } as ProjectSnapshot
      } as unknown as Partial<EditorState>);
    as('collaborator');
    expect(offered(ref)).toBe(true);
    for (const role of ['viewer', 'copyEditor']) {
      as(role);
      await refused(ref, /Only the host and collaborators/);
    }
    store.setState({ remote: { phase: 'idle' } } as unknown as Partial<EditorState>);
  });

  it('changes nothing of a list connected to a collection since its menu opened', async () => {
    const ref = part('cards', 'role', 0);
    expect(offered(ref)).toBe(true);
    const snap = store.getState().snapshot!;
    const state = structuredClone(snap.state);
    (state.pages[state.site.homePageId].nodes[placed.cards.id] as InstanceNode).listSources = {
      items: { collection: 'posts', map: {} }
    } as never;
    store.setState({ snapshot: { ...snap, state } });
    const before = session.revision;
    await actions.deletePart(ref);
    expect(session.revision).toBe(before);
    expect(lastToast()?.text).toMatch(/comes from an entry/);
  });
});

describe('the field a code component’s part shows (codePartField)', () => {
  const read = (markup: string, script = 'const a = 1 < 2;', extra: Partial<ComponentDefinition> = {}) =>
    codePartField(
      {
        ...defOf('hero'),
        properties: { badge: P.str('Badge', 'New'), link: P.link('Link'), image: P.image('Image') },
        parts: {
          root: { nodeId: 'root', label: 'Root', styleControls: [] },
          badge: { nodeId: 'badge', label: 'Badge', styleControls: [] }
        },
        source: `<script>\n\timport SoImage from '../runtime/Image.svelte';\n\timport { has } from '../runtime/util.js';\n\tlet { badge, link, image, so_o, so_text } = $props();\n\t${script}\n</script>\n<section class={so_o?.root}>${markup}</section>\n<style>p > a { color: red }</style>`,
        ...extra
      } as ComponentDefinition,
      'badge'
    );
  const p = `<p class={['b', so_o?.badge]} data-so-text={so_text?.('badge')}>{badge}</p>`;
  const shown = { binding: { $prop: 'badge' } };

  it('goes when it is alone in a block that tests the field', () => {
    for (const cond of ['has(badge)', 'badge', 'has(link) && has(badge)', 'badge?.trim()'])
      expect(read(`{#if ${cond}}${p}{/if}`), cond).toEqual({ ...shown, goes: true });
    expect(read(`{#if has(badge)}\n\t<div>\n\t\t${p}\n\t</div>\n{/if}`)).toEqual({ ...shown, goes: true });
    expect(read(`{#if has(badge)}<p data-so-part="badge"><span data-so-text={so_text?.('badge')}>{badge}</span></p>{/if}`)).toEqual({
      ...shown,
      goes: true
    });
    expect(read(`{#if has(image)}<SoImage {image} class={so_o?.badge} />{/if}`)).toEqual({ binding: { $prop: 'image' }, goes: true });
  });

  it('stays when emptying the field would leave it, show something else, or take something with it', () => {
    for (const markup of [
      p,
      `{#if has(link)}${p}{/if}`,
      `{#if has(badge) || has(link)}${p}{/if}`,
      `{#if !has(badge)}${p}{/if}`,
      `{#if has(badge)}${p}{:else}<i>None</i>{/if}`,
      `{#if has(badge)}${p}<a href="/x">Book</a>{/if}`,
      `{#if has(badge)}${p}{/if}{#if has(badge) && has(link)}<a href="/x">Book</a>{/if}`,
      `{#if has(badge)}${p}{/if}${p}`
    ])
      expect(read(markup), markup).toEqual({ ...shown, goes: false });
    // An empty picture is still a value.
    expect(read(`{#if image}<SoImage {image} class={so_o?.badge} />{/if}`)).toMatchObject({ goes: false });
  });

  it('stays when the code reads the field anywhere else, unless only to ask whether there is anything to show', () => {
    const own = `{#if has(badge)}${p}{/if}`;
    for (const [markup, script] of [
      [`${own}<h2>{badge}</h2>`],
      [`${own}{#if has(link)}<i>x</i>{:else if badge}<a href="/offers">Offers</a>{/if}`],
      [`${own}<code>{'<!--'}</code>{#if badge}<i>x</i>{/if}<code>{'-->'}</code>`],
      [`<div class:on={!!badge}><i>x</i></div>${own}`],
      [`{#if /x&&badge&&y/.test(link)}${p}{/if}`],
      [own, "const shown = $derived(badge || 'Featured');"],
      [`{#if hasAny}<b>Fixed words</b>${own}{/if}`, 'const hasAny = $derived(has(badge) || has(link));'],
      [own, 'const has = (v) => v !== null;'],
      [`{#if has(badge)}<Frame>${p}</Frame>{/if}`],
      [`{#if has(badge) || has(link)}${own}{#if true}<a href="/book">Book</a>{/if}{/if}`],
      [`${own}<div class:badge><i>x</i></div>`],
      [own + "<i>{`'${badge}'`}</i>"],
      [`{#each [1, 2] as n (n)}${own}{/each}`],
      [`{#snippet mark()}${own}{/snippet}{#each [1, 2] as n (n)}{@render mark()}{/each}`],
      [`{#if has(badge) || has(link)}${own}{#each link.concat(more) as l (l)}<a href="/x">x</a>{/each}{/if}`],
      [`${own}<a aria-label='Book the "{badge}" package' href="/x">Book</a>`]
    ] as Array<[string, string?]>)
      expect(read(markup, script), `${markup} ${script}`).toMatchObject({ goes: false });
    expect(read(`{#if hasAny}<div>${own}</div>{/if}`, 'const hasAny = $derived(has(badge) || has(link));')).toEqual({
      ...shown,
      goes: true
    });
    expect(read(`<nav aria-label={has(badge) ? badge : 'Tabs'}><i>x</i></nav>${own}`)).toEqual({ ...shown, goes: true });
    expect(
      read(`{#if hasAny}${own}{#if has(link)}<a href="/x">Book</a>{/if}{/if}`, 'const hasAny = $derived(has(badge) || has(link));')
    ).toEqual({ ...shown, goes: true });
    expect(read(`{#if has(badge)}${p}{/if}<i class={so_o?.['badge']}>x</i>`)).toBeNull();
    for (const also of [
      `<i data-so-part={which}>x</i>`,
      `<i data-so-part={'badge'}>Always here</i>`,
      `<i data-so-part="{'badge'}">Always here</i>`
    ])
      expect(read(own + also), also).toBeNull();
  });

  it('is none for a part showing several fields, or markup that can’t be read', () => {
    expect(read(`<div class={so_o?.badge}>${p}<i>x</i></div>`.replace('so_o?.badge]} data', 'so_o?.other]} data'))).toBeNull();
    expect(read(`{#if has(badge)}<p {...rest} class={so_o?.badge} data-so-text={so_text?.('badge')}>{badge}</p>{/if}`)).toBeNull();
    expect(read(`{#if has(badge)}${p}`)).toBeNull();
  });
});
