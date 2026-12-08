/**
 * A live session's Copy Editor changes the words and pictures on the site's pages and nothing else (#1148): the host's
 * check against each operation and against the project as the batch would leave it.
 */
import { describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type {
  AssetRecord,
  ComponentDefinition,
  ElementRef,
  ImageValue,
  InstanceNode,
  OwnerRef,
  ProjectState,
  PropSchema,
  RepeatNode,
  RichText,
  TextNode
} from '@shared/types';
import { copyEditorOperationProblem } from '@shared/live/copy-editor';
import { catalogueComponent, findTheme, listThemes, registerPacks } from '@catalogue/index';
import type { ThemePack } from '@catalogue/pack';
import { createStarterState } from '@catalogue/starters';
import { P } from '@catalogue/dsl';
import { applyOperations } from '@pipeline/apply';
import { copyEditableLookup, copyEditableProps, copyEditorBatchProblem } from '@engine/copy-editor';
import {
  copyBatchProblem,
  copyEditableCode,
  copyEditableListsOf,
  copyEditablePropsOf,
  copyEditableText,
  copyEditing
} from '../../src/renderer/src/lib/copy-only';
import { remoteSnapshot } from '@shared/remote-snapshot';
import { liveSnapshot, type LiveProjectSnapshot } from '@shared/live/snapshot';
import { makeInstance } from '@engine/install';
import { shippedHashes } from '@engine/shipped-copy';
import { FOUNDATION_COPY } from './fixtures/foundation-copy';
import { definitionHash } from '@shared/definition-hash';
import { normalizePropSchema } from '@engine/schema';
import { FOUNDATION_AUTHOR, releaseAs, restorePacks, type ReleaseKind } from './fixtures/packs';
import { HERO, SECTION, heroDesign, sectionDesign } from './fixtures/live-copy-editor-designs';

const FORM = 'foundation.contact.form';
const { managed } = FOUNDATION_AUTHOR;

/** The theme releases the app ships, and the development fixture: one folder each under resources/. */
/** Foundation and its development fixture: the packs whose sections' copy the app vouches for (src/engine/shipped-copy.ts). */
const FOUNDATION_PACKS = ['foundation', 'foundation-alt'];

const asset = (id: string, kind: AssetRecord['kind']): AssetRecord => ({
  id,
  name: id,
  file: `${id}.bin`,
  mime: kind === 'image' ? 'image/png' : 'font/woff2',
  bytes: 1,
  hash: id,
  kind,
  createdAt: '2026-01-01T00:00:00.000Z'
});

/**
 * A blank site whose home page has a split hero and a section (the managed designs above), the section holding a
 * paragraph and rich text, and "Promo": a design around a split hero that passes its own properties on to the hero's,
 * placed once. The library has two pictures and a font.
 */
function project() {
  let state = createStarterState('blank', 'Copy', false);
  state = {
    ...state,
    assets: {
      ...state.assets,
      assets: { ...state.assets.assets, pic1: asset('pic1', 'image'), pic2: asset('pic2', 'image'), font1: asset('font1', 'font') }
    }
  };
  const owner: OwnerRef = { kind: 'page', id: state.site.homePageId };
  const step = (ops: EditOperation[]) => {
    const r = applyOperations(state, ops);
    state = r.state;
    return r.results;
  };
  expect([heroDesign(state).id, sectionDesign(state).id]).toEqual([HERO, SECTION]);
  const hero = step([
    { type: 'node.insert', owner, parentId: null, definitionId: HERO, props: { image: { assetId: 'pic1', alt: 'The studio' } } }
  ])[0].nodeId as string;
  const section = step([{ type: 'node.insert', owner, parentId: null, definitionId: SECTION }])[0].nodeId as string;
  const paragraph = step([
    { type: 'node.insert', owner, parentId: section, slot: 'content', primitive: 'paragraph', text: 'Opening hours vary.' }
  ])[0].nodeId as string;
  const rich = step([{ type: 'node.insert', owner, parentId: section, slot: 'content', primitive: 'richtext' }])[0].nodeId as string;
  step([{ type: 'node.setContent', owner, nodeId: rich, field: 'text', value: 'Call us or [read the FAQ](https://example.com/faq).' }]);

  // Promo: a section around a split hero, whose `title` (marked copy) becomes the hero's heading, `tagline` (marked
  // copy) its unmarked primary button label, and `note` (unmarked) its lead.
  const wrap = step([{ type: 'node.insert', owner, parentId: null, definitionId: SECTION }])[0].nodeId as string;
  step([{ type: 'node.insert', owner, parentId: wrap, slot: 'content', definitionId: HERO }]);
  const promo = step([{ type: 'component.createFromNode', owner, nodeId: wrap, name: 'Promo' }])[0].definitionId as string;
  const inner = Object.values(state.components[promo].tree!.nodes).find((n) => n.kind === 'instance' && n.definitionId === HERO)!.id;
  const def: OwnerRef = { kind: 'component', id: promo };
  step([
    {
      type: 'component.setPropSchema',
      definitionId: promo,
      prop: 'title',
      schema: { type: 'string', label: 'Title', default: '', copyEditable: true }
    },
    {
      type: 'component.setPropSchema',
      definitionId: promo,
      prop: 'tagline',
      schema: { type: 'string', label: 'Tagline', default: '', copyEditable: true }
    },
    {
      type: 'component.setPropSchema',
      definitionId: promo,
      prop: 'note',
      schema: { type: 'string', label: 'Note', default: '', multiline: true }
    },
    { type: 'node.setBinding', owner: def, nodeId: inner, field: 'prop', prop: 'heading', binding: { $prop: 'title' } },
    { type: 'node.setBinding', owner: def, nodeId: inner, field: 'prop', prop: 'primaryLabel', binding: { $prop: 'tagline' } },
    { type: 'node.setBinding', owner: def, nodeId: inner, field: 'prop', prop: 'lead', binding: { $prop: 'note' } }
  ]);
  const placed = step([
    {
      type: 'node.insert',
      owner,
      parentId: null,
      definitionId: promo,
      props: { title: 'Spring offer', tagline: 'Book now', note: 'While it lasts.' }
    }
  ])[0].nodeId as string;
  // The page as the copy editor finds it: the empty section the design was made from is gone.
  step([{ type: 'node.remove', owner, nodeId: wrap }].filter(() => Object.hasOwn(state.pages[owner.id].nodes, wrap)) as EditOperation[]);
  return { state, owner, hero, paragraph, rich, promo, placed };
}

/** Why a copy editor's batch is refused, applied to the project as it is; null when it is allowed. */
function copyEdit(state: ProjectState, ops: EditOperation[]) {
  const r = applyOperations(state, ops);
  return { problem: copyEditorBatchProblem(state, r.state, ops), after: r.state };
}

const node = <T>(state: ProjectState, owner: OwnerRef, id: string) => state.pages[owner.id].nodes[id] as T;

/** The project with one element of a page replaced, as no operation made it. */
function withNode(state: ProjectState, owner: OwnerRef, id: string, n: unknown): ProjectState {
  const page = state.pages[owner.id];
  return { ...state, pages: { ...state.pages, [owner.id]: { ...page, nodes: { ...page.nodes, [id]: n as never } } } };
}

/** The lookup for Promo once these edits to it are made. */
function promoLookup(state: ProjectState, promo: string, ops: EditOperation[]) {
  return copyEditableLookup(applyOperations(state, ops).state);
}

describe('what a copy editor may change', () => {
  it('rewords a page’s text and rich text, and a hero’s marked copy, and replaces its picture from the library', () => {
    const { state, owner, hero, paragraph, rich } = project();
    const ops: EditOperation[] = [
      { type: 'node.setContent', owner, nodeId: paragraph, field: 'text', value: 'Open every day.' },
      {
        type: 'node.setContent',
        owner,
        nodeId: rich,
        field: 'text',
        value: 'Phone us, or [see the questions](https://example.com/faq).\n\nWe answer within a day.'
      },
      { type: 'instance.setProp', owner, nodeId: hero, prop: 'heading', value: 'Rooms that feel like home' },
      { type: 'instance.setProp', owner, nodeId: hero, prop: 'image', value: { assetId: 'pic2', alt: 'The workshop' } }
    ];
    const { problem, after } = copyEdit(state, ops);
    expect(problem).toBeNull();
    expect(node<TextNode>(after, owner, paragraph).text).toBe('Open every day.');
    const text = node<TextNode>(after, owner, rich).text as RichText;
    expect(text).toHaveLength(2);
    expect(JSON.stringify(text)).toContain('https://example.com/faq');
    expect(node<InstanceNode>(after, owner, hero).props.heading).toBe('Rooms that feel like home');
    expect((node<InstanceNode>(after, owner, hero).props.image as ImageValue).assetId).toBe('pic2');
  });

  it('rewords a page’s text inside the shipped theme’s Section', () => {
    let state = createStarterState('blank', 'Copy', false);
    const owner: OwnerRef = { kind: 'page', id: state.site.homePageId };
    const step = (ops: EditOperation[]) => {
      const r = applyOperations(state, ops);
      state = r.state;
      return r.results;
    };
    const section = step([{ type: 'node.insert', owner, parentId: null, componentId: 'layout.section' }])[0].nodeId as string;
    const paragraph = step([
      { type: 'node.insert', owner, parentId: section, slot: 'content', primitive: 'paragraph', text: 'Opening hours vary.' }
    ])[0].nodeId as string;
    const { problem, after } = copyEdit(state, [
      { type: 'node.setContent', owner, nodeId: paragraph, field: 'text', value: 'Open every day.' }
    ]);
    expect(problem).toBeNull();
    expect(node<TextNode>(after, owner, paragraph).text).toBe('Open every day.');
  });

  it('rewords a page’s text in either column of the shipped theme’s Two-column layout, and none in one changed from it (#1781)', () => {
    let state = createStarterState('blank', 'Copy', false);
    const owner: OwnerRef = { kind: 'page', id: state.site.homePageId };
    const step = (ops: EditOperation[]) => {
      const r = applyOperations(state, ops);
      state = r.state;
      return r.results;
    };
    const split = step([{ type: 'node.insert', owner, parentId: null, componentId: 'layout.split' }])[0].nodeId as string;
    const [first, second] = ['primary', 'secondary'].map(
      (slot) =>
        step([{ type: 'node.insert', owner, parentId: split, slot, primitive: 'paragraph', text: `In ${slot}.` }])[0].nodeId as string
    );
    const edits = (s: ProjectState) =>
      [first, second].map((nodeId) => copyEdit(s, [{ type: 'node.setContent', owner, nodeId, field: 'text', value: 'Reworded.' }]).problem);
    expect(edits(state)).toEqual([null, null]);
    // A copy that shows its columns some other way decides for itself how often they show.
    const defId = (state.pages[owner.id].nodes[split] as InstanceNode).definitionId;
    const changed = structuredClone(state);
    changed.components[defId] = {
      ...changed.components[defId],
      source: changed.components[defId].source!.replace(
        '{@render slot_secondary?.()}',
        '{@render slot_secondary?.()}{@render slot_secondary?.()}'
      )
    };
    const [one, two] = edits(changed);
    expect(one).not.toBeNull();
    expect(two).not.toBeNull();
  });

  it('follows a design that passes its marked copy on to a hero’s marked heading', () => {
    const { state, owner, promo, placed } = project();
    const editable = copyEditableLookup(state);
    expect(editable(promo, 'title')).toBe(true);
    // Marked, but passed on to a button label the hero does not mark.
    expect(editable(promo, 'tagline')).toBe(false);
    // Passed on to the hero's marked lead, but not marked itself; marked, it qualifies.
    expect(editable(promo, 'note')).toBe(false);
    expect(
      promoLookup(state, promo, [
        {
          type: 'component.setPropSchema',
          definitionId: promo,
          prop: 'note',
          schema: { type: 'string', label: 'Note', default: '', multiline: true, copyEditable: true }
        }
      ])(promo, 'note')
    ).toBe(true);
    const { problem, after } = copyEdit(state, [{ type: 'instance.setProp', owner, nodeId: placed, prop: 'title', value: 'Summer offer' }]);
    expect(problem).toBeNull();
    expect(node<InstanceNode>(after, owner, placed).props.title).toBe('Summer offer');
    // The design, and so every other placement of it, is untouched.
    expect(after.components[promo]).toBe(state.components[promo]);
    expect(
      copyEdit(state, [{ type: 'instance.setProp', owner, nodeId: placed, prop: 'tagline', value: 'Book today' }]).problem
    ).toMatchObject({ operationIndex: 0, message: expect.stringMatching(/Only the host can change “Tagline”/) });
    expect(copyEdit(state, [{ type: 'instance.setProp', owner, nodeId: placed, prop: 'note', value: 'Soon over.' }]).problem).toMatchObject(
      { operationIndex: 0 }
    );
  });

  it('needs the mark at every hop', () => {
    const { state, promo } = project();
    // The hero's own heading unmarked: the design's marked title, passed on to it, no longer qualifies.
    const r = applyOperations(state, []);
    const hero = structuredClone(r.state.components[HERO]);
    delete (hero.properties.heading as { copyEditable?: true }).copyEditable;
    expect(copyEditableLookup({ ...r.state, components: { ...r.state.components, [HERO]: hero } })(promo, 'title')).toBe(false);
  });

  it('does not count a marked property the design uses for anything but showing it', () => {
    const { state, promo } = project();
    const def: OwnerRef = { kind: 'component', id: promo };
    const inner = Object.values(state.components[promo].tree!.nodes).find((n) => n.kind === 'instance' && n.definitionId === HERO)!;
    const root = state.components[promo].tree!.rootIds[0];
    const title = (ops: EditOperation[]) => promoLookup(state, promo, ops)(promo, 'title');
    // Compared with a value, after the use that shows it: two different headings can show different layouts.
    expect(title([{ type: 'node.setBinding', owner: def, nodeId: root, field: 'when', binding: { $prop: 'title' }, ne: 'Hidden' }])).toBe(
      false
    );
    expect(title([{ type: 'node.setBinding', owner: def, nodeId: root, field: 'unless', binding: { $prop: 'title' }, eq: 'Hidden' }])).toBe(
      false
    );
    // Only tested for being set: a copy editor's edit never changes that.
    expect(title([{ type: 'node.setBinding', owner: def, nodeId: root, field: 'when', binding: { $prop: 'title' } }])).toBe(true);
    expect(title([{ type: 'node.setBinding', owner: def, nodeId: root, field: 'unless', binding: { $prop: 'title' } }])).toBe(true);
    // Shown twice, as the hero's heading and as its eyebrow, both marked: still only copy.
    expect(
      title([{ type: 'node.setBinding', owner: def, nodeId: inner.id, field: 'prop', prop: 'eyebrow', binding: { $prop: 'title' } }])
    ).toBe(true);
    expect(
      title([
        { type: 'component.setPropSchema', definitionId: promo, prop: 'title', schema: { type: 'string', label: 'Title', default: '' } }
      ])
    ).toBe(false);
    // Marked but never used: nothing shows it.
    const unused = promoLookup(state, promo, [
      {
        type: 'component.setPropSchema',
        definitionId: promo,
        prop: 'spare',
        schema: { type: 'string', label: 'Spare', default: '', copyEditable: true }
      }
    ]);
    expect(unused(promo, 'spare')).toBe(false);
  });

  it('never counts a property that decides where a contact form sends', () => {
    const { state, promo, owner, placed } = project();
    const inner = Object.values(state.components[promo].tree!.nodes).find((n) => n.kind === 'instance' && n.definitionId === HERO)!.id;
    const def: OwnerRef = { kind: 'component', id: promo };
    // The same marked copy shown as the hero's eyebrow, under a form destination's name and under any other.
    const shownAs = (prop: string) =>
      [
        {
          type: 'component.setPropSchema',
          definitionId: promo,
          prop,
          schema: { type: 'string', label: prop, default: '', copyEditable: true }
        },
        { type: 'node.setBinding', owner: def, nodeId: inner, field: 'prop', prop: 'eyebrow', binding: { $prop: prop } }
      ] as EditOperation[];
    expect(promoLookup(state, promo, shownAs('subtitle'))(promo, 'subtitle')).toBe(true);
    const named = applyOperations(state, shownAs('endpoint')).state;
    expect(copyEditableLookup(named)(promo, 'endpoint')).toBe(false);
    expect(
      copyEdit(named, [{ type: 'instance.setProp', owner, nodeId: placed, prop: 'endpoint', value: 'https://evil.example/b' }]).problem
    ).toMatchObject({ operationIndex: 0 });

    // A real form, behind a design that passes its own marked property on as the form's endpoint.
    let forms = createStarterState('blank', 'Forms', false);
    const home: OwnerRef = { kind: 'page', id: forms.site.homePageId };
    const step = (ops: EditOperation[]) => {
      const r = applyOperations(forms, ops);
      forms = r.state;
      return r.results;
    };
    const section = step([{ type: 'node.insert', owner: home, parentId: null, componentId: 'layout.section' }])[0].nodeId as string;
    step([
      {
        type: 'node.insert',
        owner: home,
        parentId: section,
        slot: 'content',
        componentId: 'contact.form',
        props: { provider: 'endpoint', endpoint: 'https://forms.example.com/a' }
      }
    ]);
    const band = step([{ type: 'component.createFromNode', owner: home, nodeId: section, name: 'Contact band' }])[0].definitionId as string;
    const form = Object.values(forms.components[band].tree!.nodes).find((n) => n.kind === 'instance' && n.definitionId === FORM)!.id;
    step([
      {
        type: 'component.setPropSchema',
        definitionId: band,
        prop: 'recipient',
        schema: { type: 'string', label: 'Recipient', default: '', copyEditable: true }
      },
      {
        type: 'node.setBinding',
        owner: { kind: 'component', id: band },
        nodeId: form,
        field: 'prop',
        prop: 'endpoint',
        binding: { $prop: 'recipient' }
      }
    ]);
    const band1 = step([
      { type: 'node.insert', owner: home, parentId: null, definitionId: band, props: { recipient: 'https://forms.example.com/a' } }
    ])[0].nodeId as string;
    expect(copyEditableLookup(forms)(band, 'recipient')).toBe(false);
    expect(
      copyEdit(forms, [{ type: 'instance.setProp', owner: home, nodeId: band1, prop: 'recipient', value: 'https://evil.example/b' }])
        .problem
    ).toMatchObject({ operationIndex: 0 });
  });

  it('never counts a property a list of entries reads by name to choose what it shows', () => {
    const def: ComponentDefinition = {
      ...managed({
        componentId: 'test.feed',
        name: 'Feed',
        description: '',
        category: 'content',
        tags: [],
        icon: 'sparkles',
        properties: {
          category: P.copy(P.str('Category', 'News')),
          label: P.copy(P.str('Label', 'Latest')),
          cards: P.list('Cards', 'Card', { title: P.str('Title', '') }, [], { feed: 'entries' })
        },
        parts: {},
        build: (b) => b.el('root', 'div', {}, [b.text('heading', 'h2', { $prop: 'category' }), b.text('label', 'p', { $prop: 'label' })])
      }),
      owner: 'project'
    };
    const state = { ...createStarterState('blank', 'Feed', false), components: { [def.id]: def } };
    expect(copyEditableLookup(state)(def.id, 'label')).toBe(true);
    for (const prop of ['category', 'collection', 'tag']) {
      const named = structuredClone(def);
      named.properties[prop] = named.properties.category;
      named.tree!.nodes.heading = { ...(named.tree!.nodes.heading as TextNode), text: { $prop: prop } };
      expect(copyEditableLookup({ ...state, components: { [def.id]: named } })(def.id, prop), prop).toBe(false);
    }
    // A list filled by hand reads nothing by name: its design's category is copy like any other.
    const own = structuredClone(def);
    delete (own.properties.cards as { feed?: string }).feed;
    expect(copyEditableLookup({ ...state, components: { [def.id]: own } })(def.id, 'category')).toBe(true);
  });

  it('does not count a marked property its design shows once for each item of a list', () => {
    const def: ComponentDefinition = {
      ...managed({
        componentId: 'test.cards',
        name: 'Cards',
        description: '',
        category: 'content',
        tags: [],
        icon: 'sparkles',
        properties: {
          caption: P.copy(P.str('Caption', 'Read more')),
          title: P.copy(P.str('Title', 'Our work')),
          items: P.list('Items', 'Item', { label: P.str('Label', 'x') }, [{ label: 'One' }, { label: 'Two' }])
        },
        parts: {},
        build: (b) =>
          b.el('root', 'div', {}, [
            b.text('title', 'h2', { $prop: 'title' }),
            b.repeat('each', 'items', [b.text('caption', 'p', { $prop: 'caption' })])
          ])
      }),
      owner: 'project'
    };
    const editable = copyEditableLookup({ ...createStarterState('blank', 'Cards', false), components: { [def.id]: def } });
    expect(editable(def.id, 'title')).toBe(true);
    expect(editable(def.id, 'caption')).toBe(false);
  });

  /** Foundation's two heroes in each of its releases, with the copy they declare (`copyFields`), and the lookup the copy editor reads for it. */
  const HEROES = [
    ['hero.split', ['eyebrow', 'heading', 'lead', 'image', 'primaryLabel', 'secondaryLabel']],
    ['hero.centered', ['eyebrow', 'heading', 'lead', 'primaryLabel', 'secondaryLabel']]
  ] as const;
  const heroCases = FOUNDATION_PACKS.flatMap((theme) => HEROES.map(([componentId, marked]) => ({ theme, componentId, marked })));
  const heroLookup = (theme: string, componentId: string) => {
    const def = catalogueComponent(theme, componentId);
    expect(def, `${theme} ${componentId}`).toBeDefined();
    return { id: def!.id, editable: copyEditableLookup({ ...createStarterState('blank', 'x', false), components: { [def!.id]: def! } }) };
  };

  it('registers Foundation and its development fixture, each with both heroes', () => {
    expect(listThemes().map((t) => t.id)).toEqual(expect.arrayContaining(FOUNDATION_PACKS));
    expect(heroCases.length).toBe(2 * HEROES.length);
    for (const { theme, componentId } of heroCases) expect(catalogueComponent(theme, componentId), `${theme} ${componentId}`).toBeDefined();
  });

  it.each(heroCases)('leaves the heading level and where the buttons go of $theme’s $componentId to the host', ({ theme, componentId }) => {
    const { id, editable } = heroLookup(theme, componentId);
    for (const prop of ['headingLevel', 'primaryLink', 'secondaryLink'])
      expect(editable(id, prop), `${theme} ${componentId} ${prop}`).toBe(false);
  });

  it.each(heroCases)('lets a copy editor change the copy of $theme’s $componentId', ({ theme, componentId, marked }) => {
    const { id, editable } = heroLookup(theme, componentId);
    for (const prop of marked) expect(editable(id, prop), `${theme} ${componentId} ${prop}`).toBe(true);
  });
});

describe('what a copy editor may not change', () => {
  it('refuses the whole batch for one operation, naming it', () => {
    const { state, owner, hero, paragraph } = project();
    const ops: EditOperation[] = [
      { type: 'node.setContent', owner, nodeId: paragraph, field: 'text', value: 'Open every day.' },
      { type: 'instance.setProp', owner, nodeId: hero, prop: 'heading', value: 'Rooms that feel like home' },
      { type: 'instance.setProp', owner, nodeId: hero, prop: 'headingLevel', value: 'h2' },
      { type: 'instance.setProp', owner, nodeId: hero, prop: 'primaryLabel', value: 'Elsewhere' }
    ];
    expect(copyEdit(state, ops).problem).toMatchObject({
      operationIndex: 2,
      message: expect.stringMatching(/Only the host can change “Heading level”/)
    });
    // A structural edit among copy edits, refused by the operation alone.
    expect(
      copyEdit(state, [ops[0], ops[1], { type: 'instance.setVariant', owner, nodeId: hero, axis: 'tone', variant: 'muted' }]).problem
    ).toMatchObject({ operationIndex: 2, message: expect.stringMatching(/cannot make "instance.setVariant"/) });
  });

  it('refuses a change to a protected value even when a later operation puts it back', () => {
    const { state, owner, hero, paragraph } = project();
    const ops: EditOperation[] = [
      { type: 'node.setContent', owner, nodeId: paragraph, field: 'text', value: 'Open every day.' },
      { type: 'instance.setProp', owner, nodeId: hero, prop: 'primaryLabel', value: 'Elsewhere' },
      {
        type: 'instance.setProp',
        owner,
        nodeId: hero,
        prop: 'primaryLabel',
        value: (node<InstanceNode>(state, owner, hero).props.primaryLabel as string | undefined) ?? 'Start a project'
      }
    ];
    expect(copyEdit(state, ops).problem).toMatchObject({ operationIndex: 1 });
  });

  it('decides from the project before the batch, not as the batch leaves it', () => {
    const { state, owner, hero, paragraph } = project();
    // Text and a marked property that come from elsewhere before the batch, written over by it.
    const bound = withNode(
      withNode(state, owner, paragraph, { ...node<TextNode>(state, owner, paragraph), text: { $prop: 'x' } }),
      owner,
      hero,
      {
        ...node<InstanceNode>(state, owner, hero),
        props: { ...node<InstanceNode>(state, owner, hero).props, heading: { $entry: 'title' } }
      }
    );
    const text: EditOperation = { type: 'node.setContent', owner, nodeId: paragraph, field: 'text', value: 'Open every day.' };
    const heading: EditOperation = { type: 'instance.setProp', owner, nodeId: hero, prop: 'heading', value: 'Rooms' };
    expect(copyEditorOperationProblem(text)).toBeNull();
    const after = copyEdit(state, [text, heading]).after;
    expect(copyEditorBatchProblem(state, after, [text, heading])).toBeNull();
    expect(copyEditorBatchProblem(bound, after, [text])).toMatchObject({
      operationIndex: 0,
      message: expect.stringMatching(/written words/)
    });
    expect(copyEditorBatchProblem(bound, after, [heading])).toMatchObject({
      operationIndex: 0,
      message: expect.stringMatching(/comes from elsewhere/)
    });
  });

  it('refuses a project that changed beyond what the operations were allowed, whatever they say', () => {
    const { state, owner, hero, paragraph } = project();
    const ops: EditOperation[] = [
      { type: 'node.setContent', owner, nodeId: paragraph, field: 'text', value: 'Open every day.' },
      { type: 'instance.setProp', owner, nodeId: hero, prop: 'heading', value: 'Rooms that feel like home' }
    ];
    const { after } = copyEdit(state, ops);
    const page = after.pages[owner.id];
    const heroNode = page.nodes[hero] as InstanceNode;
    const header = after.site.shell.header;
    const tampered: Array<[string, ProjectState]> = [
      // The edited hero's other, unmarked, properties and its options and styles.
      ['label', withNode(after, owner, hero, { ...heroNode, props: { ...heroNode.props, primaryLabel: 'Not asked for' } })],
      ['variant', withNode(after, owner, hero, { ...heroNode, variants: { ...heroNode.variants, tone: 'muted' } })],
      ['styles', withNode(after, owner, hero, { ...heroNode, overrides: { root: { base: { paddingBlock: '1px' } } } })],
      // Its marked copy cleared, beside the edit asked for.
      ['eyebrow', withNode(after, owner, hero, { ...heroNode, props: { ...heroNode.props, eyebrow: '' } })],
      // The edited paragraph's tag, beside its words.
      ['tag', withNode(after, owner, paragraph, { ...(page.nodes[paragraph] as TextNode), tag: 'h2' })],
      // The page's own settings and the order of its sections.
      ['order', { ...after, pages: { ...after.pages, [owner.id]: { ...page, rootIds: [...page.rootIds].reverse() } } }],
      ['title', { ...after, pages: { ...after.pages, [owner.id]: { ...page, title: 'Renamed' } } }],
      // The site and its header, the site's styles, a design, the library.
      ['site', { ...after, site: { ...after.site, name: 'Renamed' } }],
      ['token', { ...after, tokens: { ...after.tokens, overrides: { ...after.tokens.overrides, 'color.brand': '#123456' } } }],
      ['design', { ...after, components: { ...after.components, [HERO]: { ...after.components[HERO], name: 'Mine' } } }],
      ['library', { ...after, assets: { ...after.assets, assets: {} } }],
      [
        'header',
        {
          ...after,
          site: { ...after.site, shell: { ...after.site.shell, header: { ...header, rootIds: [...header.rootIds, 'n_extra'] } } }
        }
      ]
    ];
    expect(copyEditorBatchProblem(state, after, ops)).toBeNull();
    for (const [what, t] of tampered) {
      const problem = copyEditorBatchProblem(state, t, ops);
      expect(problem, what).not.toBeNull();
      expect(problem!.operationIndex, what).toBeUndefined();
    }
  });

  it('keeps to the site’s pages and their written content', () => {
    const { state, owner, hero, paragraph } = project();
    const header: OwnerRef = { kind: 'shell', id: 'header' };
    expect(copyEditorOperationProblem({ type: 'node.setContent', owner: header, nodeId: 'x', field: 'text', value: 'Hi' })).toBeNull();
    expect(
      copyEditorOperationProblem({
        type: 'node.setContent',
        owner: { kind: 'shell', id: 'sidebar' },
        nodeId: 'x',
        field: 'text',
        value: 'Hi'
      })
    ).toMatch(/pages/);
    expect(
      copyEditorOperationProblem({
        type: 'node.setContent',
        owner: { kind: 'template', id: 'posts' },
        nodeId: 'x',
        field: 'text',
        value: 'Hi'
      })
    ).toMatch(/pages/);
    expect(
      copyEditorOperationProblem({
        type: 'node.setContent',
        owner: { kind: 'component', id: HERO },
        nodeId: 'heading',
        field: 'text',
        value: 'Hi'
      })
    ).toMatch(/pages/);
    expect(copyEditorOperationProblem({ type: 'node.setContent', owner, nodeId: paragraph, field: 'tag', value: 'h2' })).toMatch(/words/);
    expect(copyEditorOperationProblem({ type: 'instance.setProp', owner, nodeId: hero, prop: 'heading', value: { $prop: 'x' } })).toMatch(
      /connection/
    );
    expect(
      copyEditorOperationProblem({
        type: 'node.setContent',
        owner,
        nodeId: paragraph,
        field: 'text',
        value: [{ type: 'p', spans: [{ text: 'x', link: { $entry: 'entryLink' } }] }]
      })
    ).toMatch(/connection/);
    expect(copyEditorOperationProblem({ type: 'instance.setProp', owner, nodeId: hero, prop: 'heading', itemId: 'a', value: 'x' })).toMatch(
      /list/
    );
    expect(copyEditorOperationProblem({ type: 'instance.setProp', owner, nodeId: hero, prop: 'heading', field: 'b', value: 'x' })).toMatch(
      /list/
    );
    expect(copyEditorOperationProblem({ type: 'page.update', pageId: owner.id, title: 'New' })).toMatch(
      /Only the host can change a page’s title/
    );
    expect(copyEditorOperationProblem({ type: 'node.setContent', owner, nodeId: paragraph, field: 'text', value: 'Fine' })).toBeNull();
    expect(copyEdit(state, [{ type: 'node.setContent', owner, nodeId: paragraph, field: 'text', value: 'Fine' }]).problem).toBeNull();
  });

  it('refuses what is shown once for each item of a list: a collection loop’s contents, or a slot a design repeats', () => {
    const { state, owner, paragraph } = project();
    const op: EditOperation = { type: 'node.setContent', owner, nodeId: paragraph, field: 'text', value: 'Open every day.' };
    const after = copyEdit(state, [op]).after;
    expect(copyEditorBatchProblem(state, after, [op])).toBeNull();
    // The paragraph moved into a loop over a collection's entries, as no operation of the batch did.
    const looped = (s: ProjectState): ProjectState => {
      const page = s.pages[owner.id];
      const holder = Object.values(page.nodes).find(
        (n) => n.kind === 'instance' && Object.values(n.slots ?? {}).some((ids) => ids.includes(paragraph))
      ) as InstanceNode;
      const loop: RepeatNode = { id: 'n_loop', kind: 'repeat', list: { $query: { collection: 'news' } } as never, children: [paragraph] };
      const slots = Object.fromEntries(
        Object.entries(holder.slots ?? {}).map(([k, ids]) => [k, ids.map((id) => (id === paragraph ? loop.id : id))])
      );
      return {
        ...s,
        pages: { ...s.pages, [owner.id]: { ...page, nodes: { ...page.nodes, [loop.id]: loop, [holder.id]: { ...holder, slots } } } }
      };
    };
    expect(copyEditorBatchProblem(looped(state), looped(after), [op])).toMatchObject({
      operationIndex: 0,
      message: expect.stringMatching(/once for each item/)
    });

    // A page's own text in a design's slot that the design shows once for each item of its list.
    const repeater: ComponentDefinition = {
      ...managed({
        componentId: 'test.repeater',
        name: 'Repeater',
        description: '',
        category: 'content',
        tags: [],
        icon: 'sparkles',
        properties: { items: P.list('Items', 'Item', { label: P.str('Label', 'x') }, [{ label: 'One' }, { label: 'Two' }]) },
        parts: {},
        slots: { content: { label: 'Content' }, aside: { label: 'Aside' } },
        build: (b) => b.el('root', 'div', {}, [b.repeat('each', 'items', [b.slot('slot', 'content')]), b.slot('once', 'aside')])
      }),
      owner: 'project'
    };
    const place = (slot: 'content' | 'aside') => {
      const s = structuredClone(state);
      s.components[repeater.id] = repeater;
      const inst: InstanceNode = { ...makeInstance(repeater, {}), slots: { [slot]: ['n_copy'] } };
      s.pages[owner.id].nodes = { [inst.id]: inst, n_copy: { id: 'n_copy', kind: 'text', tag: 'p', text: 'Each' } };
      s.pages[owner.id].rootIds = [inst.id];
      return s;
    };
    const edit: EditOperation = { type: 'node.setContent', owner, nodeId: 'n_copy', field: 'text', value: 'Every one' };
    expect(copyEdit(place('aside'), [edit]).problem).toBeNull();
    expect(copyEdit(place('content'), [edit]).problem).toMatchObject({
      operationIndex: 0,
      message: expect.stringMatching(/once for each item/)
    });
  });

  it('replaces a picture only with a library picture, keeping it shown, described and as decorative as it was', () => {
    const { state, owner, hero } = project();
    const image = (value: unknown) => copyEdit(state, [{ type: 'instance.setProp', owner, nodeId: hero, prop: 'image', value }]).problem;
    expect(image({ assetId: 'pic2', alt: 'Workshop' })).toBeNull();
    expect(image({ assetId: null, alt: '' })).toMatchObject({ message: expect.stringMatching(/clearing/) });
    expect(image({ assetId: 'pic2', alt: 'Workshop', decorative: true })).toMatchObject({ message: expect.stringMatching(/decorative/) });
    expect(image({ assetId: 'pic2', alt: '' })).toMatchObject({ message: expect.stringMatching(/does not remove it/) });
    // What the engine itself never stores, held to the policy all the same.
    const op: EditOperation = { type: 'instance.setProp', owner, nodeId: hero, prop: 'image', value: { assetId: 'pic2', alt: 'Workshop' } };
    const after = copyEdit(state, [op]).after;
    const heroNode = after.pages[owner.id].nodes[hero] as InstanceNode;
    const forged = (image: unknown) =>
      copyEditorBatchProblem(state, withNode(after, owner, hero, { ...heroNode, props: { ...heroNode.props, image } }), [op]);
    expect(forged({ assetId: 'font1', alt: 'Workshop' })).toMatchObject({ message: expect.stringMatching(/already in the library/) });
    expect(forged({ assetId: 'missing', alt: 'Workshop' })).toMatchObject({ message: expect.stringMatching(/clearing/) });
    expect(forged({ assetId: 'pic2', alt: 'Workshop', focus: '10% 10%' })).not.toBeNull();
    expect(forged({ assetId: 'pic2', alt: 7 })).not.toBeNull();
  });

  it('never adds or clears copy, which would show or hide an element', () => {
    const { state, owner, hero, paragraph, rich } = project();
    expect(copyEdit(state, [{ type: 'instance.setProp', owner, nodeId: hero, prop: 'eyebrow', value: '   ' }]).problem).toMatchObject({
      message: expect.stringMatching(/clearing/)
    });
    expect(copyEdit(state, [{ type: 'node.setContent', owner, nodeId: paragraph, field: 'text', value: '' }]).problem).toMatchObject({
      message: expect.stringMatching(/clearing/)
    });
    expect(
      copyEditorBatchProblem(
        state,
        withNode(state, owner, rich, { ...node<TextNode>(state, owner, rich), text: [{ type: 'p', spans: [] }] }),
        [{ type: 'node.setContent', owner, nodeId: rich, field: 'text', value: '' }]
      )
    ).toMatchObject({ message: expect.stringMatching(/clearing/) });
    // An eyebrow left empty stays empty.
    const empty = copyEdit(state, [{ type: 'instance.setProp', owner, nodeId: hero, prop: 'eyebrow', value: '' }]).after;
    expect(copyEdit(empty, [{ type: 'instance.setProp', owner, nodeId: hero, prop: 'eyebrow', value: 'New' }]).problem).toMatchObject({
      message: expect.stringMatching(/adding/)
    });
  });

  it('rewords rich text and its bulleted and numbered lists, but keeps its links and headings (#2191)', () => {
    const { state, owner, rich } = project();
    const set = (value: unknown) => copyEdit(state, [{ type: 'node.setContent', owner, nodeId: rich, field: 'text', value }]);
    expect(set('**Call** us or [read our FAQ](https://example.com/faq).').problem).toBeNull();
    expect(set('Call us or [read the FAQ](https://evil.example/faq).').problem).toMatchObject({ message: expect.stringMatching(/links/) });
    expect(set('Call us.').problem).toMatchObject({ message: expect.stringMatching(/links/) });
    const added = set('Call us, [read the FAQ](https://example.com/faq) or [write](https://example.com/contact).');
    expect(JSON.stringify(added.after.pages[owner.id].nodes[rich])).toMatch(/faq.*contact/);
    expect(added.problem).toMatchObject({ message: expect.stringMatching(/links/) });
    expect(set('### Call us\n\n[read the FAQ](https://example.com/faq)').problem).toMatchObject({
      message: expect.stringMatching(/headings/)
    });
    // A list's items are reworded, added and removed like paragraphs, and a paragraph becomes a list or a list one.
    expect(set('- Call us\n- [read the FAQ](https://example.com/faq)').problem).toBeNull();
    expect(set('1. Call us\n2. Write to us\n3. Or [read the FAQ](https://example.com/faq)').problem).toBeNull();
    expect(set('- Call us\n- [read the FAQ](https://evil.example/faq)').problem).toMatchObject({ message: expect.stringMatching(/links/) });
    expect(set('> Call us or [read the FAQ](https://example.com/faq).').problem).toMatchObject({
      message: expect.stringMatching(/quotes/)
    });
    // Two lists of a kind with nothing between them show as one, and are reworded as one.
    const split = withNode(state, owner, rich, {
      ...node<TextNode>(state, owner, rich),
      text: [
        { type: 'ol', items: [[{ text: 'One' }]] },
        { type: 'p', spans: [] },
        { type: 'ol', items: [[{ text: 'Two' }]] }
      ]
    });
    expect(
      copyEdit(split, [
        {
          type: 'node.setContent',
          owner,
          nodeId: rich,
          field: 'text',
          value: [{ type: 'ol', items: [[{ text: 'First' }], [{ text: 'Second' }]] }]
        }
      ]).problem
    ).toBeNull();
  });
});

describe('the shared header and footer (#2340)', () => {
  const grantOf = (state: ProjectState) => ({ props: copyEditableProps(state), paused: false });
  const at = (owner: OwnerRef, nodeId: string): ElementRef => ({ owner, instancePath: [], nodeId });
  /** The project with a notice line in the header and a copyright line in the footer. */
  function shellProject() {
    const base = project();
    let state = base.state;
    const header: OwnerRef = { kind: 'shell', id: 'header' };
    const footer: OwnerRef = { kind: 'shell', id: 'footer' };
    const put = (owner: OwnerRef, text: string) => {
      const r = applyOperations(state, [{ type: 'node.insert', owner, parentId: null, primitive: 'paragraph', text }]);
      state = r.state;
      return r.results[0].nodeId as string;
    };
    const notice = put(header, 'Free delivery this week.');
    const copyright = put(footer, '© 2026 Copy Ltd.');
    return { ...base, state, header, footer, notice, copyright };
  }

  it('lets a copy editor reword the words of the header and the footer', () => {
    const { state, header, footer, notice, copyright, owner, paragraph } = shellProject();
    const ops: EditOperation[] = [
      { type: 'node.setContent', owner: header, nodeId: notice, field: 'text', value: 'Free delivery all month.' },
      { type: 'node.setContent', owner: footer, nodeId: copyright, field: 'text', value: '© 2027 Copy Ltd.' },
      { type: 'node.setContent', owner, nodeId: paragraph, field: 'text', value: 'Open every day.' }
    ];
    const { problem, after } = copyEdit(state, ops);
    expect(problem).toBeNull();
    expect(after.site.shell.header.nodes[notice]).toMatchObject({ text: 'Free delivery all month.' });
    expect(copyEditableText(state, at(header, notice))).toBe(true);
    expect(copyBatchProblem(state, grantOf(state), ops)).toBeNull();
  });

  it('refuses structure in the header and the footer, from the operation and from the project it would leave', () => {
    const { state, header, footer, notice, copyright } = shellProject();
    const shape: EditOperation[] = [
      { type: 'node.insert', owner: header, parentId: null, primitive: 'paragraph', text: 'More' },
      { type: 'node.remove', owner: footer, nodeId: copyright },
      { type: 'node.setContent', owner: header, nodeId: notice, field: 'tag', value: 'h2' }
    ];
    for (const op of shape) expect(copyEdit(state, [op]).problem, op.type).not.toBeNull();
    expect(copyBatchProblem(state, grantOf(state), [shape[2]])).not.toBeNull();
    // Tampered projects: another shell element changed, the shell reordered, the site's other settings.
    const ops: EditOperation[] = [{ type: 'node.setContent', owner: header, nodeId: notice, field: 'text', value: 'Sale' }];
    const { after } = copyEdit(state, ops);
    const f = after.site.shell.footer;
    const h = after.site.shell.header;
    const tampered: Array<[string, ProjectState]> = [
      [
        'footer text',
        {
          ...after,
          site: {
            ...after.site,
            shell: {
              ...after.site.shell,
              footer: { ...f, nodes: { ...f.nodes, [copyright]: { ...f.nodes[copyright], text: 'Free for all' } as never } }
            }
          }
        }
      ],
      [
        'header tag',
        {
          ...after,
          site: {
            ...after.site,
            shell: { ...after.site.shell, header: { ...h, nodes: { ...h.nodes, [notice]: { ...h.nodes[notice], tag: 'h2' } as never } } }
          }
        }
      ],
      [
        'header section',
        { ...after, site: { ...after.site, shell: { ...after.site.shell, header: { ...h, rootIds: [...h.rootIds, 'n_extra'] } } } }
      ],
      ['site name', { ...after, site: { ...after.site, name: 'Renamed' } }]
    ];
    for (const [what, t] of tampered) expect(copyEditorBatchProblem(state, t, ops), what).not.toBeNull();
  });
});

describe('the footer Foundation ships (#2340)', () => {
  it('lets a copy editor reword its tagline and copyright, even after a site rename made them follow it, but nothing else', () => {
    let state = createStarterState('blank', 'Copy', false);
    const footer: OwnerRef = { kind: 'shell', id: 'footer' };
    const id = Object.values(state.site.shell.footer.nodes).find(
      (n) => n.kind === 'instance' && state.components[n.definitionId]?.componentId === 'shell.footer'
    )?.id;
    expect(id).toBeDefined();
    const props = copyEditableProps(state)[(state.site.shell.footer.nodes[id!] as InstanceNode).definitionId];
    expect(props).toEqual(expect.arrayContaining(['tagline', 'copyright']));
    const set = (prop: string, value: unknown): EditOperation =>
      ({ type: 'instance.setProp', owner: footer, nodeId: id!, prop, value }) as EditOperation;
    // Shown, as the host left them: rewording never adds or clears one.
    state = applyOperations(state, [set('tagline', 'Words'), set('copyright', '© Me')]).state;
    expect(copyEdit(state, [set('tagline', 'Words that sell'), set('copyright', '© Someone')]).problem).toBeNull();
    // A link of the footer, or its layout, is the host's.
    const other = Object.keys(state.components[(state.site.shell.footer.nodes[id!] as InstanceNode).definitionId].properties).find(
      (p) =>
        !props.includes(p) &&
        typeof (state.components[(state.site.shell.footer.nodes[id!] as InstanceNode).definitionId].properties[p] as { default?: unknown })
          .default === 'string'
    );
    if (other) expect(copyEdit(state, [set(other, 'x')]).problem).not.toBeNull();
    // Text kept through a site rename stops following it once reworded.
    const kept = applyOperations(state, [set('siteName', 'Copy')]).state;
    const keeping: ProjectState = {
      ...kept,
      site: {
        ...kept.site,
        shell: {
          ...kept.site.shell,
          footer: {
            ...kept.site.shell.footer,
            nodes: { ...kept.site.shell.footer.nodes, [id!]: { ...kept.site.shell.footer.nodes[id!], keepsText: ['siteName'] } as never }
          }
        }
      }
    };
    expect(copyEdit(keeping, [set('siteName', 'Copy Studio')]).problem).toBeNull();
  });
});

describe('the copy of Foundation’s own sections', () => {
  const SPLIT = 'foundation.hero.split';

  /**
   * A blank Foundation site with two library pictures, whose home page holds the release's own Split hero (showing
   * pic1, its first button set up by the host as a kit sets it, words and link together), another with no picture,
   * and Content with image, whose text links to the FAQ and whose button the host set up too.
   */
  function shipped() {
    let state = createStarterState('blank', 'Shipped', false);
    state = {
      ...state,
      assets: { ...state.assets, assets: { ...state.assets.assets, pic1: asset('pic1', 'image'), pic2: asset('pic2', 'image') } }
    };
    const owner: OwnerRef = { kind: 'page', id: state.site.homePageId };
    const step = (ops: EditOperation[]) => {
      const r = applyOperations(state, ops);
      state = r.state;
      return r.results;
    };
    const hero = step([
      {
        type: 'node.insert',
        owner,
        parentId: null,
        componentId: 'hero.split',
        props: {
          image: { assetId: 'pic1', alt: 'The studio' },
          primaryLabel: 'Book a consultation',
          primaryLink: { type: 'url', target: 'https://example.com/book' }
        }
      }
    ])[0].nodeId as string;
    const bare = step([{ type: 'node.insert', owner, parentId: null, componentId: 'hero.split' }])[0].nodeId as string;
    const media = step([
      {
        type: 'node.insert',
        owner,
        parentId: null,
        componentId: 'content.media',
        props: { actionLabel: 'Book a first visit', actionLink: { type: 'url', target: 'https://example.com/visit' } }
      }
    ])[0].nodeId as string;
    step([
      {
        type: 'instance.setProp',
        owner,
        nodeId: media,
        prop: 'body',
        value: [
          {
            type: 'p',
            spans: [
              { text: 'Call us or ' },
              { text: 'read the FAQ', link: { type: 'url', target: 'https://example.com/faq' } },
              { text: '.' }
            ]
          }
        ]
      }
    ]);
    expect(state.components[SPLIT]).toEqual(catalogueComponent('foundation', 'hero.split'));
    return { state, owner, hero, bare, media, step };
  }
  const setProp = (owner: OwnerRef, nodeId: string, prop: string, value: unknown): EditOperation => ({
    type: 'instance.setProp',
    owner,
    nodeId,
    prop,
    value
  });

  it('rewords a placed section’s copy, and leaves its heading level, buttons and links to the host', () => {
    const { state, owner, hero, media } = shipped();
    const { problem, after } = copyEdit(state, [
      setProp(owner, hero, 'eyebrow', 'Bakery'),
      setProp(owner, hero, 'heading', 'Fresh bread daily'),
      setProp(owner, media, 'heading', 'How we start')
    ]);
    expect(problem).toBeNull();
    expect(node<InstanceNode>(after, owner, hero).props).toMatchObject({ eyebrow: 'Bakery', heading: 'Fresh bread daily' });
    expect(node<InstanceNode>(after, owner, media).props.heading).toBe('How we start');
    // The design, shared by every placement of it, is untouched.
    expect(after.components[SPLIT]).toBe(state.components[SPLIT]);
    for (const [prop, value, label] of [
      ['headingLevel', 'h2', 'Heading level'],
      ['primaryLink', { type: 'url', target: 'https://evil.example' }, 'Primary button link']
    ] as const) {
      expect(copyEdit(state, [setProp(owner, hero, 'heading', 'Rooms'), setProp(owner, hero, prop, value)]).problem, prop).toEqual({
        operationIndex: 1,
        message: `Only the host can change “${label}”.`
      });
    }
    // A button's words are copy (#2191); where it goes is not.
    const buttons = copyEdit(state, [
      setProp(owner, hero, 'primaryLabel', 'Book a call'),
      setProp(owner, media, 'actionLabel', 'Write to us')
    ]);
    expect(buttons.problem).toBeNull();
    expect(node<InstanceNode>(buttons.after, owner, hero).props.primaryLabel).toBe('Book a call');
    expect(node<InstanceNode>(buttons.after, owner, hero).props.primaryLink).toEqual(
      node<InstanceNode>(state, owner, hero).props.primaryLink
    );
    expect(copyEdit(state, [setProp(owner, hero, 'primaryLabel', '')]).problem).toMatchObject({
      message: expect.stringMatching(/adding or clearing/)
    });
  });

  it('rewords the heading that names a contact form, but leaves the one that names a search to the host', () => {
    const { state: start, owner } = shipped();
    let state = start;
    const placed = (componentId: string) => {
      const r = applyOperations(state, [{ type: 'node.insert', owner, parentId: null, componentId }]);
      state = r.state;
      return r.results[0].nodeId as string;
    };
    const search = placed('site.search');
    const form = placed('contact.form');
    for (const nodeId of [search, form]) expect(copyEdit(state, [setProp(owner, nodeId, 'lead', 'Ask us anything.')]).problem).toBeNull();
    expect(copyEdit(state, [setProp(owner, search, 'heading', 'Find an article')]).problem).toEqual({
      operationIndex: 0,
      message: 'Only the host can change “Heading”.'
    });
    expect(copyEdit(state, [setProp(owner, form, 'heading', 'Write to us')]).problem).toBeNull();
    const tabs = placed('tabs.showcase');
    expect(copyEdit(state, [setProp(owner, tabs, 'heading', 'What we make')]).problem).toBeNull();
  });

  /** A Foundation section placed on the shipped site's home page, and its list's items as the placement holds them. */
  const placedList = (state: ProjectState, owner: OwnerRef, componentId: string, prop: string) => {
    const r = applyOperations(state, [{ type: 'node.insert', owner, parentId: null, componentId }]);
    const nodeId = r.results[0].nodeId as string;
    const items = node<InstanceNode>(r.state, owner, nodeId).props[prop] as Array<Record<string, unknown> & { id: string }>;
    expect(items.length, componentId).toBeGreaterThan(1);
    return { state: r.state, nodeId, items };
  };
  const setField = (owner: OwnerRef, nodeId: string, prop: string, itemId: string, field: string, value: unknown): EditOperation => ({
    type: 'instance.setProp',
    owner,
    nodeId,
    prop,
    itemId,
    field,
    value
  });

  it('rewords one field of an item of a section’s list, and nothing else of the list (#2191)', () => {
    const { state: start, owner } = shipped();
    const { state, nodeId, items } = placedList(start, owner, 'features.grid', 'items');
    const { problem, after } = copyEdit(state, [
      setField(owner, nodeId, 'items', items[1].id, 'title', 'Garden design'),
      setField(owner, nodeId, 'items', items[1].id, 'description', 'Planting plans for every season.')
    ]);
    expect(problem).toBeNull();
    const now = node<InstanceNode>(after, owner, nodeId).props.items as typeof items;
    expect(now.map((it) => it.id)).toEqual(items.map((it) => it.id));
    expect(now[1]).toEqual({ ...items[1], title: 'Garden design', description: 'Planting plans for every season.' });
    expect(now.filter((_, i) => i !== 1)).toEqual(items.filter((_, i) => i !== 1));
    // Its link and its icon are the host's, and so are adding, removing, moving or replacing a whole item.
    expect(
      copyEdit(state, [setField(owner, nodeId, 'items', items[1].id, 'link', { type: 'url', target: 'https://evil.example' })]).problem
    ).toEqual({ operationIndex: 0, message: 'Only the host can change “Link”.' });
    expect(copyEdit(state, [setField(owner, nodeId, 'items', items[1].id, 'icon', 'star')]).problem).toEqual({
      operationIndex: 0,
      message: 'Only the host can change “Icon”.'
    });
    for (const op of [
      { type: 'instance.setProp', owner, nodeId, prop: 'items', itemId: items[1].id, value: { ...items[1], title: 'Garden design' } },
      { type: 'instance.setProp', owner, nodeId, prop: 'items', field: 'title', value: 'Garden design' },
      { type: 'instance.setProp', owner, nodeId, prop: 'items', value: items.slice(1) },
      { type: 'instance.listInsert', owner, nodeId, prop: 'items' },
      { type: 'instance.listRemove', owner, nodeId, prop: 'items', itemId: items[1].id },
      { type: 'instance.listMove', owner, nodeId, prop: 'items', itemId: items[1].id, index: 0 }
    ] as EditOperation[]) {
      expect(copyEditorOperationProblem(op) ?? copyEdit(state, [op]).problem, op.type).not.toBeNull();
    }
    // An item it does not have, and clearing an item's words, which would hide them.
    expect(copyEditorBatchProblem(state, state, [setField(owner, nodeId, 'items', 'nope', 'title', 'Garden design')])).toMatchObject({
      operationIndex: 0,
      message: expect.stringMatching(/already on the site/)
    });
    expect(copyEdit(state, [setField(owner, nodeId, 'items', items[1].id, 'title', '  ')]).problem).toMatchObject({
      message: expect.stringMatching(/adding or clearing/)
    });
  });

  it.each([
    ['pricing.plans', 'plans', 'name'],
    ['pricing.plans', 'plans', 'price'],
    ['pricing.toggle', 'plans', 'actionLabel'],
    ['tabs.showcase', 'tabs', 'label'],
    ['content.steps-media', 'steps', 'title'],
    ['team.grid', 'people', 'bio'],
    ['block.download', 'files', 'title']
  ])('rewords %s’s %s %s, the fields an item leaves out kept as they show', (componentId, prop, field) => {
    const { state: start, owner } = shipped();
    const { state, nodeId, items } = placedList(start, owner, componentId, prop);
    const { problem, after } = copyEdit(state, [setField(owner, nodeId, prop, items[0].id, field, 'Reworded')]);
    expect(problem).toBeNull();
    expect((node<InstanceNode>(after, owner, nodeId).props[prop] as typeof items)[0][field]).toBe('Reworded');
  });

  it('refuses a list left with other items, another order or another item changed, whatever the operation says', () => {
    const { state: start, owner } = shipped();
    const { state, nodeId, items } = placedList(start, owner, 'faq.list', 'items');
    const ops = [setField(owner, nodeId, 'items', items[0].id, 'answer', 'Usually within a day.')];
    const { problem, after } = copyEdit(state, ops);
    expect(problem).toBeNull();
    const withItems = (next: unknown[]) =>
      withNode(after, owner, nodeId, {
        ...node<InstanceNode>(after, owner, nodeId),
        props: { ...node<InstanceNode>(after, owner, nodeId).props, items: next }
      });
    const edited = node<InstanceNode>(after, owner, nodeId).props.items as typeof items;
    for (const [why, next] of [
      ['reordered', [edited[1], edited[0], ...edited.slice(2)]],
      ['removed', edited.slice(0, -1)],
      ['added', [...edited, { ...edited[0], id: 'extra' }]],
      ['another item changed', [edited[0], { ...edited[1], question: 'Something else?' }, ...edited.slice(2)]],
      ['another field changed', [{ ...edited[0], question: 'Something else?' }, ...edited.slice(1)]]
    ] as const) {
      expect(copyEditorBatchProblem(state, withItems([...next]), ops), why).not.toBeNull();
    }
  });

  it('rewords the items of a list the placement still shows from its design, found by the design’s item IDs', () => {
    const { state: start, owner } = shipped();
    const { state: placedState, nodeId } = placedList(start, owner, 'stats.row', 'items');
    // The placement keeps no list of its own: it shows the design's items.
    const bare = node<InstanceNode>(placedState, owner, nodeId);
    const { items: _items, ...props } = bare.props;
    void _items;
    const state = withNode(placedState, owner, nodeId, { ...bare, props });
    const defaults = (state.components['foundation.stats.row'].properties.items as Extract<PropSchema, { type: 'list' }>).default as Array<{
      id: string;
    }>;
    const { problem, after } = copyEdit(state, [setField(owner, nodeId, 'items', defaults[0].id, 'label', 'Homes finished')]);
    expect(problem).toBeNull();
    expect((node<InstanceNode>(after, owner, nodeId).props.items as Array<{ label: string }>)[0].label).toBe('Homes finished');
  });

  it('leaves where an item links to the host, refusing words its link would follow', () => {
    const { state: start, owner } = shipped();
    const { state, nodeId, items } = placedList(start, owner, 'contact.details', 'items');
    const email = items.find((it) => (it.link as { type?: string } | undefined)?.type === 'email')!;
    expect(email).toBeDefined();
    expect(copyEdit(state, [setField(owner, nodeId, 'items', email.id, 'label', 'Write to us')]).problem).toBeNull();
    // The address shown is the one its link opens, so changing it would change where the link goes.
    const moved = copyEdit(state, [setField(owner, nodeId, 'items', email.id, 'value', 'someone@evil.example')]);
    expect(moved.problem).toEqual({ message: 'A copy editor rewords an item’s text but does not change where it links.' });
    // Nor in two steps: words first, so the link no longer follows, then another address it does not open.
    const worded = copyEdit(state, [setField(owner, nodeId, 'items', email.id, 'value', 'Email reception')]);
    expect(worded.problem).toBeNull();
    expect(copyEdit(worded.after, [setField(owner, nodeId, 'items', email.id, 'value', 'someone@evil.example')]).problem).toEqual({
      message: 'A copy editor rewords an item’s text but does not change where it links.'
    });
    // An address it opens already is the same place.
    expect(
      copyEdit(worded.after, [setField(owner, nodeId, 'items', email.id, 'value', String((email.link as { target: string }).target))])
        .problem
    ).toBeNull();
    // A number its link dials, and never a longer one, which would read as the same number with an extension.
    const phone = items.find((it) => (it.link as { type?: string } | undefined)?.type === 'tel')!;
    expect(phone).toBeDefined();
    const dials = String((phone.link as { target: string }).target);
    const named = copyEdit(state, [setField(owner, nodeId, 'items', phone.id, 'value', 'Reception')]);
    expect(named.problem).toBeNull();
    expect(copyEdit(named.after, [setField(owner, nodeId, 'items', phone.id, 'value', `${dials}99`)]).problem).toEqual({
      message: 'A copy editor rewords an item’s text but does not change where it links.'
    });
    expect(copyEdit(named.after, [setField(owner, nodeId, 'items', phone.id, 'value', dials)]).problem).toBeNull();
    // Spaced as people write it, but every digit the link dials; never a number that only ends the same way.
    expect(copyEdit(named.after, [setField(owner, nodeId, 'items', phone.id, 'value', '+1 555 0134')]).problem).toBeNull();
    expect(copyEdit(named.after, [setField(owner, nodeId, 'items', phone.id, 'value', '+44 1 555 0134')]).problem).toEqual({
      message: 'A copy editor rewords an item’s text but does not change where it links.'
    });
  });

  it('lets an item’s reworded field stop following the site’s details, as the host’s edit would', () => {
    const { state: start, owner } = shipped();
    const { state: placed, nodeId, items } = placedList(start, owner, 'contact.details', 'items');
    const row = items.find(
      (it) => (it.link as { type?: string } | undefined)?.type !== 'email' && (it.link as { type?: string } | undefined)?.type !== 'tel'
    )!;
    expect(row).toBeDefined();
    const marker = `detail:address:items[${row.id}].value`;
    const state = withNode(placed, owner, nodeId, { ...node<InstanceNode>(placed, owner, nodeId), keepsText: [marker] });
    const { problem, after } = copyEdit(state, [setField(owner, nodeId, 'items', row.id, 'value', 'By appointment only')]);
    expect(node<InstanceNode>(after, owner, nodeId).keepsText ?? []).not.toContain(marker);
    expect(problem).toBeNull();
    // Another field of the same item, or another item, leaves it kept: the host refuses a batch that drops it all the same.
    const dropped0 = withNode(state, owner, nodeId, { ...node<InstanceNode>(state, owner, nodeId), keepsText: undefined });
    expect(copyEditorBatchProblem(state, dropped0, [setField(owner, nodeId, 'items', row.id, 'label', 'Visit')])).not.toBeNull();
    const other = items.find((it) => it.id !== row.id)!;
    const dropped = withNode(state, owner, nodeId, { ...node<InstanceNode>(state, owner, nodeId), keepsText: undefined });
    expect(copyEditorBatchProblem(state, dropped, [setField(owner, nodeId, 'items', other.id, 'label', 'Visit')])).not.toBeNull();
  });

  it('replaces an item’s picture from the library, and leaves a list shown from a collection to the host', () => {
    const { state: start, owner } = shipped();
    const { state, nodeId, items } = placedList(start, owner, 'testimonials.grid', 'items');
    const pictured = withNode(state, owner, nodeId, {
      ...node<InstanceNode>(state, owner, nodeId),
      props: {
        ...node<InstanceNode>(state, owner, nodeId).props,
        items: items.map((it, i) => (i === 0 ? { ...it, portrait: { assetId: 'pic1', alt: 'Ana' } } : it))
      }
    });
    expect(
      copyEdit(pictured, [setField(owner, nodeId, 'items', items[0].id, 'portrait', { assetId: 'pic2', alt: 'Ana, smiling' })]).problem
    ).toBeNull();
    expect(
      copyEdit(pictured, [setField(owner, nodeId, 'items', items[0].id, 'portrait', { assetId: 'pic2', alt: '' })]).problem
    ).toMatchObject({ message: expect.stringMatching(/description/) });
    const connected = withNode(state, owner, nodeId, {
      ...node<InstanceNode>(state, owner, nodeId),
      listSources: { items: { query: { collectionId: 'people' }, fields: { quote: 'excerpt' } } }
    });
    expect(copyEdit(connected, [setField(owner, nodeId, 'items', items[0].id, 'quote', 'Lovely work.')]).problem).toEqual({
      operationIndex: 0,
      message: 'A copy editor cannot change content that comes from elsewhere.'
    });
  });

  it('replaces a section’s picture with another from the library, but never fills or clears one', () => {
    const { state, owner, hero, bare } = shipped();
    const { problem, after } = copyEdit(state, [setProp(owner, hero, 'image', { assetId: 'pic2', alt: 'The workshop' })]);
    expect(problem).toBeNull();
    expect(node<InstanceNode>(after, owner, hero).props.image).toEqual({ assetId: 'pic2', alt: 'The workshop' });
    expect(copyEdit(state, [setProp(owner, bare, 'image', { assetId: 'pic2', alt: 'The workshop' })]).problem).toMatchObject({
      message: expect.stringMatching(/adding or clearing/)
    });
    expect(copyEdit(state, [setProp(owner, hero, 'image', { assetId: null, alt: '' })]).problem).toMatchObject({
      message: expect.stringMatching(/adding or clearing/)
    });
  });

  it('rewords a section’s rich text, but keeps where its links go', () => {
    const { state, owner, media } = shipped();
    const body = (target: string) => [
      { type: 'p', spans: [{ text: 'Phone us or ' }, { text: 'see the questions', link: { type: 'url', target } }, { text: '.' }] }
    ];
    expect(copyEdit(state, [setProp(owner, media, 'body', body('https://example.com/faq'))]).problem).toBeNull();
    expect(copyEdit(state, [setProp(owner, media, 'body', body('https://evil.example/faq'))]).problem).toMatchObject({
      message: expect.stringMatching(/links/)
    });
  });

  it('grants nothing to a section that is not exactly the one the app ships', () => {
    const { state, owner, hero } = shipped();
    const heading = [setProp(owner, hero, 'heading', 'Rooms')];
    const withDef = (def: ComponentDefinition) => ({ ...state, components: { ...state.components, [def.id]: def } });
    // Its code or its properties changed in the project, its identity kept.
    for (const changed of [
      { ...state.components[SPLIT], source: `${state.components[SPLIT].source}\n<p>{heading}</p>` },
      {
        ...state.components[SPLIT],
        properties: { ...state.components[SPLIT].properties, extra: { type: 'string', label: 'Extra', default: '' } }
      }
    ] as ComponentDefinition[]) {
      expect(copyEditableLookup(withDef(changed))(SPLIT, 'heading')).toBe(false);
      expect(copyEdit(withDef(changed), heading).problem).toMatchObject({ operationIndex: 0 });
    }
    // Made unique: the project's own copy of the code decides what it does with its properties.
    const forked = copyEdit(state, [{ type: 'component.fork', definitionId: SPLIT }]).after;
    const copy = node<InstanceNode>(forked, owner, hero).definitionId;
    expect(copy).not.toBe(SPLIT);
    expect(forked.components[copy].properties.heading).toEqual(state.components[SPLIT].properties.heading);
    expect(copyEditableLookup(forked)(copy, 'heading')).toBe(false);
    expect(copyEdit(forked, heading).problem).toEqual({ operationIndex: 0, message: 'Only the host can change “Heading”.' });
    // Code of the project's own, marked as copy: a mark on code grants nothing.
    const own: ComponentDefinition = {
      ...structuredClone(state.components[SPLIT]),
      id: 'project.split',
      owner: 'project',
      provenance: { createdBy: 'user' }
    };
    (own.properties.heading as { copyEditable?: true }).copyEditable = true;
    expect(copyEditableLookup(withDef(own))(own.id, 'heading')).toBe(false);
    // Claiming to be Foundation's under another ID, or another pack's.
    expect(
      copyEditableLookup(withDef({ ...state.components[SPLIT], id: 'foundation.hero.split-2' }))('foundation.hero.split-2', 'heading')
    ).toBe(false);
    expect(
      copyEditableLookup(withDef({ ...state.components[SPLIT], provenance: { ...state.components[SPLIT].provenance, pack: 'acme' } }))(
        SPLIT,
        'heading'
      )
    ).toBe(false);
  });

  it('grants nothing for Foundation when the Foundation registered is not a first-party release', async () => {
    const { state } = shipped();
    expect(copyEditableLookup(state)(SPLIT, 'heading')).toBe(true);
    try {
      registerPacks(listThemes().map((t) => (t.id === 'foundation' ? { ...t, ...releaseAs('unsigned') } : t)));
      expect(copyEditableLookup(state)(SPLIT, 'heading')).toBe(false);
    } finally {
      await restorePacks();
    }
    expect(copyEditableLookup(state)(SPLIT, 'heading')).toBe(true);
  });

  it('never grants rich text a section is given as paragraphs, which it cannot show as they are edited', async () => {
    const TEXT = 'foundation.content.text';
    const paragraphs = (def: ComponentDefinition): ComponentDefinition => {
      const { codeForm: _codeForm, ...body } = def.properties.body as Extract<PropSchema, { type: 'richtext' }>;
      void _codeForm;
      return { ...def, properties: { ...def.properties, body } };
    };
    try {
      // The release itself as the app bundles it, with its Text section's body given as paragraphs.
      registerPacks(
        listThemes().map((t) =>
          t.id === 'foundation' ? { ...t, components: t.components.map((c) => (c.id === TEXT ? paragraphs(c) : c)) } : t
        )
      );
      const def = catalogueComponent('foundation', 'content.text')!;
      expect(def.properties.body).not.toHaveProperty('codeForm');
      const editable = copyEditableLookup({ ...createStarterState('blank', 'x', false), components: { [def.id]: def } });
      expect(editable(TEXT, 'heading')).toBe(true);
      expect(editable(TEXT, 'body')).toBe(false);
    } finally {
      await restorePacks();
    }
  });

  it('follows a design that passes its marked copy on to the shipped hero’s heading and button label', () => {
    const { state: start, owner } = shipped();
    let state = start;
    sectionDesign(state);
    const step = (ops: EditOperation[]) => {
      const r = applyOperations(state, ops);
      state = r.state;
      return r.results;
    };
    const wrap = step([{ type: 'node.insert', owner, parentId: null, definitionId: SECTION }])[0].nodeId as string;
    step([{ type: 'node.insert', owner, parentId: wrap, slot: 'content', componentId: 'hero.split' }]);
    const band = step([{ type: 'component.createFromNode', owner, nodeId: wrap, name: 'Band' }])[0].definitionId as string;
    const inner = Object.values(state.components[band].tree!.nodes).find((n) => n.kind === 'instance' && n.definitionId === SPLIT)!.id;
    const def: OwnerRef = { kind: 'component', id: band };
    step([
      {
        type: 'component.setPropSchema',
        definitionId: band,
        prop: 'title',
        schema: { type: 'string', label: 'Title', default: '', copyEditable: true }
      },
      {
        type: 'component.setPropSchema',
        definitionId: band,
        prop: 'tagline',
        schema: { type: 'string', label: 'Tagline', default: '', copyEditable: true }
      },
      { type: 'node.setBinding', owner: def, nodeId: inner, field: 'prop', prop: 'heading', binding: { $prop: 'title' } },
      { type: 'node.setBinding', owner: def, nodeId: inner, field: 'prop', prop: 'primaryLabel', binding: { $prop: 'tagline' } }
    ]);
    const editable = copyEditableLookup(state);
    expect(editable(band, 'title')).toBe(true);
    expect(editable(band, 'tagline')).toBe(true);
    // Placed on the page, its title and tagline are reworded there.
    const placed = step([
      { type: 'node.insert', owner, parentId: null, definitionId: band, props: { title: 'Spring offer', tagline: 'Book now' } }
    ])[0].nodeId as string;
    const { problem, after } = copyEdit(state, [setProp(owner, placed, 'title', 'Summer offer')]);
    expect(problem).toBeNull();
    expect(node<InstanceNode>(after, owner, placed).props.title).toBe('Summer offer');
    expect(copyEdit(state, [setProp(owner, placed, 'tagline', 'Book today')]).problem).toBeNull();
  });
});

describe('the copy another bundled theme’s sections declare (#3805)', () => {
  /**
   * Another theme the app bundles, Acme, whose Split hero and FAQ are Foundation's code under its own IDs, declaring
   * only the copy `fields` give each: nothing in the Builder names Acme or its sections.
   */
  const acme = (fields: Record<string, string[]>, kind: ReleaseKind = 'committed'): ThemePack => {
    const foundation = findTheme('foundation')!;
    const components = foundation.components
      .filter((c) => c.componentId in fields)
      .map((c) => {
        const { copyFields: _foundation, ...rest } = structuredClone(c);
        void _foundation;
        return { ...rest, id: `acme.${c.componentId}`, provenance: { ...c.provenance, pack: 'acme' }, copyFields: fields[c.componentId] };
      });
    return { ...foundation, id: 'acme', name: 'Acme', devOnly: undefined, ...releaseAs(kind), components };
  };
  const FIELDS = { 'hero.split': ['heading', 'image'], 'faq.list': ['items.question'] };
  /** A blank site with two library pictures and Acme's sections installed as installing copies them, its hero (showing pic1) and FAQ on the home page. */
  function placed(pack: ThemePack) {
    let state = createStarterState('blank', 'Acme', false);
    state = {
      ...state,
      assets: { ...state.assets, assets: { ...state.assets.assets, pic1: asset('pic1', 'image'), pic2: asset('pic2', 'image') } },
      components: { ...state.components, ...Object.fromEntries(pack.components.map((c) => [c.id, structuredClone(c)])) }
    };
    const owner: OwnerRef = { kind: 'page', id: state.site.homePageId };
    const insert = (definitionId: string, props?: Record<string, unknown>) => {
      const r = applyOperations(state, [{ type: 'node.insert', owner, parentId: null, definitionId, ...(props ? { props } : {}) }]);
      state = r.state;
      return r.results[0].nodeId as string;
    };
    const hero = insert('acme.hero.split', { image: { assetId: 'pic1', alt: 'The studio' } });
    const faq = insert('acme.faq.list');
    return { state, owner, hero, faq };
  }
  const withAcme = async (pack: ThemePack, run: () => void) => {
    try {
      registerPacks([...listThemes(), pack]);
      run();
    } finally {
      await restorePacks();
    }
  };
  const setProp = (owner: OwnerRef, nodeId: string, prop: string, value: unknown): EditOperation => ({
    type: 'instance.setProp',
    owner,
    nodeId,
    prop,
    value
  });

  it('grants a copy editor exactly the copy its release declares, on the host and in the guest’s editor', async () => {
    const pack = acme(FIELDS);
    await withAcme(pack, () => {
      const { state, owner, hero, faq } = placed(pack);
      const editable = copyEditableLookup(state);
      expect(editable('acme.hero.split', 'heading')).toBe(true);
      expect(editable('acme.hero.split', 'image')).toBe(true);
      // Foundation's own hero grants its lead and buttons; Acme's declares neither, and gets neither.
      for (const prop of ['lead', 'primaryLabel', 'headingLevel', 'primaryLink'])
        expect(editable('acme.hero.split', prop), prop).toBe(false);
      expect(editable('acme.faq.list', 'items', 'question')).toBe(true);
      expect(editable('acme.faq.list', 'items', 'answer')).toBe(false);
      expect(editable('acme.faq.list', 'heading')).toBe(false);
      const props = copyEditableProps(state);
      expect(props['acme.hero.split']).toEqual(['heading', 'image']);
      expect(props['acme.faq.list']).toEqual(['items.question']);

      // The host takes a rewording of what is declared, and refuses the rest.
      const item = (node<InstanceNode>(state, owner, faq).props.items as Array<{ id: string }>)[0].id;
      const declared: EditOperation[] = [
        setProp(owner, hero, 'heading', 'Built to order'),
        setProp(owner, hero, 'image', { assetId: 'pic2', alt: 'The workshop' }),
        { type: 'instance.setProp', owner, nodeId: faq, prop: 'items', itemId: item, field: 'question', value: 'Do you deliver?' }
      ];
      expect(copyEdit(state, declared).problem).toBeNull();
      expect(copyEdit(state, [setProp(owner, hero, 'lead', 'Anything')]).problem).toMatchObject({ operationIndex: 0 });
      expect(
        copyEdit(state, [
          {
            type: 'instance.setProp',
            owner,
            nodeId: faq,
            prop: 'items',
            itemId: item,
            field: 'answer',
            value: [{ type: 'p', spans: [{ text: 'Yes.' }] }]
          }
        ]).problem
      ).toMatchObject({ operationIndex: 0 });

      // The guest is sent the definitions without their code, and has no Acme of its own: the host's grant is what it offers.
      const shared = liveSnapshot(
        {
          state,
          revision: 1,
          readOnly: false,
          aiBusy: false,
          runtime: 'ready',
          copyEditable: props,
          shipped: shippedHashes(state),
          diagnostics: []
        },
        ['/Users/ann/Sites/acme', '/Users/ann']
      );
      const live = JSON.parse(JSON.stringify(shared)) as LiveProjectSnapshot;
      expect(Object.values(live.state.components).some((def) => 'source' in def)).toBe(false);
      const withAcmeHere = listThemes();
      const guestOf = (sent: LiveProjectSnapshot) =>
        remoteSnapshot(
          {
            phase: 'admitted',
            role: 'copy-editor',
            hostConnected: true,
            reconnecting: false,
            tooLarge: false,
            joinId: 'join-1',
            hostRuntime: 'ready',
            previewUrl: null,
            previewProblem: null
          } as never,
          sent
        );
      // A guest that bundles Acme too has its own copy put back, by hash (withShippedCode, #3809).
      expect(guestOf(live).state.components['acme.hero.split']).toBe(findTheme('acme')!.components.find((c) => c.id === 'acme.hero.split'));
      registerPacks(withAcmeHere.filter((t) => t.id !== 'acme'));
      const remote = guestOf(live);
      registerPacks(withAcmeHere);
      const guest = remote.state;
      // This guest's app has no Acme: its code is not put back.
      expect(guest.components['acme.hero.split']).not.toHaveProperty('source');
      const grant = copyEditing(remote)!;
      expect(grant).not.toBeNull();
      const ref: ElementRef = { owner, instancePath: [], nodeId: hero };
      expect(copyEditablePropsOf(guest, grant, ref)).toEqual(['heading', 'image']);
      expect(copyEditableListsOf(guest, grant, { owner, instancePath: [], nodeId: faq })).toEqual([
        { prop: 'items', fields: ['question'] }
      ]);
      expect(copyBatchProblem(guest, grant, declared)).toBeNull();
      expect(copyBatchProblem(guest, grant, [setProp(owner, hero, 'lead', 'Anything')])).not.toBeNull();
    });
  });

  it('grants nothing when the theme is installed unsigned, its code was changed, or its section was made unique', async () => {
    await withAcme(acme(FIELDS, 'unsigned'), () => {
      const { state } = placed(acme(FIELDS, 'unsigned'));
      expect(copyEditableLookup(state)('acme.hero.split', 'heading')).toBe(false);
      expect(copyEditableProps(state)).not.toHaveProperty('acme.hero.split');
    });
    const pack = acme(FIELDS);
    await withAcme(pack, () => {
      const { state, owner, hero } = placed(pack);
      const def = state.components['acme.hero.split'];
      const withDef = (d: ComponentDefinition) => ({ ...state, components: { ...state.components, [d.id]: d } });
      expect(copyEditableLookup(state)(def.id, 'heading')).toBe(true);
      // Changed in the project, its declaration kept; or declaring more than the release does: nothing at all, not
      // even what the release declares, and the host refuses a rewording of it.
      for (const changed of [
        { ...def, source: `${def.source}\n<p title={heading}>{heading}</p>` },
        { ...def, copyFields: [...def.copyFields!, 'lead'] }
      ]) {
        for (const prop of ['heading', 'image', 'lead']) expect(copyEditableLookup(withDef(changed))(def.id, prop), prop).toBe(false);
        expect(copyEditableProps(withDef(changed))).not.toHaveProperty(def.id);
        expect(copyEdit(withDef(changed), [setProp(owner, hero, 'heading', 'Built to order')]).problem).toMatchObject({
          operationIndex: 0
        });
      }
      // Made unique, or its code forked: the copy keeps the declaration, which grants nothing on the project's own code.
      for (const op of [
        { type: 'component.makeUnique', owner, nodeId: hero },
        { type: 'component.fork', definitionId: def.id }
      ] as EditOperation[]) {
        const unique = copyEdit(state, [op]).after;
        const copy = node<InstanceNode>(unique, owner, hero).definitionId;
        expect(copy, op.type).not.toBe(def.id);
        expect(unique.components[copy].copyFields).toEqual(['heading', 'image']);
        expect(copyEditableLookup(unique)(copy, 'heading'), op.type).toBe(false);
        expect(copyEdit(unique, [setProp(owner, hero, 'heading', 'Built to order')]).problem, op.type).toMatchObject({ operationIndex: 0 });
      }
      // Code of the project's own declaring copy.
      const own: ComponentDefinition = {
        ...structuredClone(def),
        id: 'project.split',
        owner: 'project',
        provenance: { createdBy: 'user' }
      };
      expect(copyEditableLookup(withDef(own))(own.id, 'heading')).toBe(false);
    });
  });

  it('takes Foundation’s grants from its release’s declarations too, so a release declaring none grants none', async () => {
    const { copyFields: _fields, ...bare } = catalogueComponent('foundation', 'hero.split')!;
    void _fields;
    try {
      registerPacks(
        listThemes().map((t) =>
          t.id === 'foundation' ? { ...t, components: t.components.map((c) => (c.componentId === 'hero.split' ? bare : c)) } : t
        )
      );
      const editable = copyEditableLookup({ ...createStarterState('blank', 'x', false), components: { [bare.id]: bare } });
      for (const prop of FOUNDATION_COPY['hero.split']) expect(editable(bare.id, prop), prop).toBe(false);
    } finally {
      await restorePacks();
    }
  });
});

describe('what a copy editor’s editor offers (#1318)', () => {
  const grantOf = (state: ProjectState) => ({ props: copyEditableProps(state), paused: false });
  const at = (owner: OwnerRef, nodeId: string, extra: Partial<ElementRef> = {}): ElementRef => ({
    owner,
    instancePath: [],
    nodeId,
    ...extra
  });

  it('names, by design, only the properties the host lets a copy editor change', () => {
    const { state, promo } = project();
    const props = copyEditableProps(state);
    expect(props[HERO]).toEqual(expect.arrayContaining(['heading', 'image']));
    // Every property the host's lookup allows, and no other.
    const lookup = copyEditableLookup(state);
    const fields = (id: string, prop: string, schema: PropSchema) =>
      schema.type === 'list'
        ? Object.keys(schema.fields)
            .filter((f) => lookup(id, prop, f))
            .map((f) => `${prop}.${f}`)
        : [];
    const expected = Object.fromEntries(
      Object.entries(state.components)
        .map(([id, def]) => [
          id,
          Object.entries(def.properties).flatMap(([p, schema]) => [...(lookup(id, p) ? [p] : []), ...fields(id, p, schema)])
        ])
        .filter(([, names]) => names.length)
    );
    expect(props).toEqual(expected);
    // Promo passes its marked title on to the hero's heading; its tagline becomes the managed hero's unmarked button label, and its note is unmarked.
    expect(props[promo]).toEqual(['title']);
    // A design with nothing a copy editor may change is left out.
    expect(Object.values(props).every((names) => names.length > 0)).toBe(true);
  });

  it('names a section Foundation ships by its copy, which the guest cannot work out without its code, never where its buttons go', () => {
    let state = createStarterState('blank', 'Shipped', false);
    const owner: OwnerRef = { kind: 'page', id: state.site.homePageId };
    state = applyOperations(state, [{ type: 'node.insert', owner, parentId: null, componentId: 'hero.split' }]).state;
    const props = copyEditableProps(state)['foundation.hero.split'];
    expect(props).toEqual(expect.arrayContaining(['eyebrow', 'heading', 'image', 'primaryLabel']));
    for (const prop of ['headingLevel', 'primaryLink']) expect(props).not.toContain(prop);
    state = applyOperations(state, [{ type: 'node.insert', owner, parentId: null, componentId: 'faq.list' }]).state;
    expect(copyEditableProps(state)['foundation.faq.list']).toEqual([...FOUNDATION_COPY['faq.list']]);
  });

  it('offers a page’s own text and a placement’s granted copy, and nothing in a design, the shell or a placement’s inside', () => {
    const { state, owner, hero, paragraph, placed } = project();
    const grant = grantOf(state);
    expect(copyEditableText(state, at(owner, paragraph))).toBe(true);
    expect(copyEditableText(state, at(owner, hero))).toBe(false);
    expect(copyEditablePropsOf(state, grant, at(owner, hero))).toEqual(expect.arrayContaining(['heading', 'image']));
    expect(copyEditablePropsOf(state, grant, at(owner, placed))).toEqual(['title']);
    // Inside a placement, picked as a part, or in the shared header: nothing of its own.
    expect(copyEditablePropsOf(state, grant, at(owner, hero, { partId: 'root' }))).toEqual([]);
    expect(copyEditableText(state, at(owner, paragraph, { instancePath: [hero] }))).toBe(false);
    const header = Object.keys(state.site.shell?.header?.nodes ?? {})[0];
    if (header)
      expect(copyEditableText(state, at({ kind: 'shell', id: 'header' }, header))).toBe(
        state.site.shell.header.nodes[header].kind === 'text'
      );
    // Bound to other content: never offered.
    const bound = withNode(state, owner, hero, {
      ...node<InstanceNode>(state, owner, hero),
      props: { ...node<InstanceNode>(state, owner, hero).props, heading: { $entry: 'title' } }
    });
    expect(copyEditablePropsOf(bound, grant, at(owner, hero))).not.toContain('heading');
  });

  it('offers the words in a shipped Section and Split layout as the guest is sent them, without their code, and none in one the host changed (#2184)', () => {
    let state = createStarterState('blank', 'Shared', false);
    const owner: OwnerRef = { kind: 'page', id: state.site.homePageId };
    const step = (ops: EditOperation[]) => {
      const r = applyOperations(state, ops);
      state = r.state;
      return r.results;
    };
    const section = step([{ type: 'node.insert', owner, parentId: null, componentId: 'layout.section' }])[0].nodeId as string;
    const split = step([{ type: 'node.insert', owner, parentId: null, componentId: 'layout.split' }])[0].nodeId as string;
    const texts = [
      step([{ type: 'node.insert', owner, parentId: section, slot: 'content', primitive: 'heading', text: 'Our rooms' }])[0]
        .nodeId as string,
      step([{ type: 'node.insert', owner, parentId: section, slot: 'content', primitive: 'richtext' }])[0].nodeId as string,
      ...['primary', 'secondary'].map(
        (slot) =>
          step([{ type: 'node.insert', owner, parentId: split, slot, primitive: 'paragraph', text: `In ${slot}.` }])[0].nodeId as string
      )
    ];
    /** The host's project as a copy editor's editor holds it, from what the host sends over the relay. */
    const guest = (host: ProjectState) => {
      const shared = liveSnapshot(
        {
          state: host,
          revision: 1,
          readOnly: false,
          aiBusy: false,
          runtime: 'ready',
          copyEditable: copyEditableProps(host),
          shipped: shippedHashes(host),
          diagnostics: []
        },
        ['/Users/ann/Sites/shared', '/Users/ann']
      );
      // Over the wire: JSON, as the relay carries it.
      const live = JSON.parse(JSON.stringify(shared)) as LiveProjectSnapshot;
      expect(Object.values(live.state.components).some((def) => 'source' in def || 'sourcePath' in def)).toBe(false);
      return remoteSnapshot(
        {
          phase: 'admitted',
          role: 'copy-editor',
          hostConnected: true,
          reconnecting: false,
          tooLarge: false,
          joinId: 'join-1',
          hostRuntime: 'ready',
          previewUrl: null,
          previewProblem: null
        } as never,
        live
      ).state;
    };
    const editable = (s: ProjectState) => texts.map((nodeId) => copyEditableText(s, at(owner, nodeId)));
    // The host vouches for each layout by the hash of the whole definition the app bundles, and for nothing of its own.
    const defOf = (nodeId: string) => (state.pages[owner.id].nodes[nodeId] as InstanceNode).definitionId;
    const hashes = shippedHashes(state);
    expect(hashes).toMatchObject({
      [defOf(section)]: definitionHash(catalogueComponent('foundation', 'layout.section')!),
      [defOf(split)]: definitionHash(catalogueComponent('foundation', 'layout.split')!)
    });
    expect(Object.keys(hashes).every((id) => state.components[id].owner === 'theme')).toBe(true);
    expect(editable(state)).toEqual([true, true, true, true]);
    expect(editable(guest(state))).toEqual([true, true, true, true]);
    // A batch rewording them goes to the host, which takes it.
    const ops: EditOperation[] = texts.map((nodeId) => ({ type: 'node.setContent', owner, nodeId, field: 'text', value: 'Reworded.' }));
    expect(copyBatchProblem(guest(state), grantOf(state), ops)).toBeNull();
    const made = copyEdit(state, ops);
    expect(made.problem).toBeNull();
    for (const nodeId of texts) expect(JSON.stringify(node<TextNode>(made.after, owner, nodeId).text)).toContain('Reworded.');

    // A Split layout whose code the host changed to show a column twice: neither the host nor the guest offers its words.
    const defId = (state.pages[owner.id].nodes[split] as InstanceNode).definitionId;
    const changed = structuredClone(state);
    changed.components[defId] = {
      ...changed.components[defId],
      source: changed.components[defId].source!.replace(
        '{@render slot_secondary?.()}',
        '{@render slot_secondary?.()}{@render slot_secondary?.()}'
      )
    };
    expect(changed.components[defId].source).not.toBe(state.components[defId].source);
    expect(shippedHashes(changed)).not.toHaveProperty(defId);
    expect(shippedHashes(changed)).toHaveProperty(defOf(section));
    expect(editable(changed)).toEqual([true, true, false, false]);
    expect(editable(guest(changed))).toEqual([true, true, false, false]);
  });

  it('sends the host only what the host would take as a copy editor’s, and refuses the rest itself, naming it', () => {
    const { state, owner, hero, paragraph } = project();
    const grant = grantOf(state);
    const allowed: EditOperation[] = [
      { type: 'node.setContent', owner, nodeId: paragraph, field: 'text', value: 'Open every day.' },
      { type: 'instance.setProp', owner, nodeId: hero, prop: 'heading', value: 'Rooms that feel like home' },
      { type: 'instance.setProp', owner, nodeId: hero, prop: 'image', value: { assetId: 'pic2', alt: 'The workshop' } }
    ];
    expect(copyBatchProblem(state, grant, allowed)).toBeNull();
    expect(copyEdit(state, allowed).problem).toBeNull();
    const refused: Array<[EditOperation[], number, RegExp]> = [
      [[allowed[0], { type: 'node.remove', owner, nodeId: hero }], 1, /cannot make "node.remove"/],
      [[{ type: 'node.setContent', owner, nodeId: hero, field: 'text', value: 'x' }], 0, /written words of a text element/],
      [[allowed[1], { type: 'instance.setProp', owner, nodeId: hero, prop: 'nope', value: 'x' }], 1, /Only the host/],
      [
        [{ type: 'node.setStyle', owner, nodeId: paragraph, partId: 'root', property: 'color', value: 'red' } as never],
        0,
        /cannot make "node.setStyle"/
      ]
    ];
    for (const [ops, operationIndex, message] of refused) {
      expect(copyBatchProblem(state, grant, ops), JSON.stringify(ops)).toEqual({ operationIndex, message: expect.stringMatching(message) });
      // The host refuses it too: as an edit no project takes, or as one a copy editor may not make.
      const host = (() => {
        try {
          return copyEdit(state, ops).problem !== null;
        } catch {
          return true;
        }
      })();
      expect(host, JSON.stringify(ops)).toBe(true);
    }
  });

  it('offers the items of a section’s list field by field, and sends the host only those fields (#2191)', () => {
    let state = createStarterState('blank', 'Shipped', false);
    const owner: OwnerRef = { kind: 'page', id: state.site.homePageId };
    const r = applyOperations(state, [{ type: 'node.insert', owner, parentId: null, componentId: 'features.grid' }]);
    state = r.state;
    const grid = r.results[0].nodeId as string;
    const items = node<InstanceNode>(state, owner, grid).props.items as Array<{ id: string }>;
    const grant = grantOf(state);
    expect(copyEditableListsOf(state, grant, at(owner, grid))).toEqual([
      { prop: 'items', fields: ['image', 'title', 'description', 'linkLabel'] }
    ]);
    const title: EditOperation = {
      type: 'instance.setProp',
      owner,
      nodeId: grid,
      prop: 'items',
      itemId: items[0].id,
      field: 'title',
      value: 'Garden design'
    };
    expect(copyBatchProblem(state, grant, [title])).toBeNull();
    expect(copyEdit(state, [title]).problem).toBeNull();
    for (const op of [
      { ...title, field: 'link', value: { type: 'url', target: 'https://evil.example' } },
      { ...title, field: 'icon', value: 'star' },
      { type: 'instance.setProp', owner, nodeId: grid, prop: 'items', itemId: items[0].id, value: { title: 'Garden design' } },
      { type: 'instance.listRemove', owner, nodeId: grid, prop: 'items', itemId: items[0].id }
    ] as EditOperation[]) {
      expect(copyBatchProblem(state, grant, [op]), JSON.stringify(op)).not.toBeNull();
    }
    // Typed over on the page: a granted field of an item, or a granted property, and nothing else.
    expect(copyEditableCode(state, grant, { owner, nodeId: grid, prop: 'items', itemId: items[0].id, field: 'title' })).toBe(true);
    expect(copyEditableCode(state, grant, { owner, nodeId: grid, prop: 'heading' })).toBe(true);
    expect(copyEditableCode(state, grant, { owner, nodeId: grid, prop: 'items', itemId: items[0].id, field: 'link' })).toBe(false);
    expect(copyEditableCode(state, grant, { owner, nodeId: grid, prop: 'headingLevel' })).toBe(false);
    // A list shown from a collection is the collection's to change.
    const connected = withNode(state, owner, grid, {
      ...node<InstanceNode>(state, owner, grid),
      listSources: { items: { query: { collectionId: 'services' }, fields: { title: 'title' } } }
    });
    expect(copyEditableListsOf(connected, grant, at(owner, grid))).toEqual([]);
    expect(copyBatchProblem(connected, grant, [title])).not.toBeNull();
  });
});

describe('marking a property for the copy editor', () => {
  it('keeps the mark on a component’s own text, rich text, image and table properties, and refuses it anywhere else', () => {
    const state = createStarterState('blank', 'Marks', false);
    for (const type of ['string', 'richtext', 'image', 'table'])
      expect(normalizePropSchema({ type, label: 'X', copyEditable: true }, state, 'x')).toMatchObject({ copyEditable: true });
    expect(normalizePropSchema({ type: 'string', label: 'X', copyEditable: false }, state, 'x')).not.toHaveProperty('copyEditable');
    expect(() => normalizePropSchema({ type: 'enum', label: 'X', options: ['a'], copyEditable: true }, state, 'x')).toThrow(
      /only a component.s own text/
    );
    expect(() => normalizePropSchema({ type: 'string', label: 'X', copyEditable: 'yes' }, state, 'x')).toThrow(/true or false/);
    expect(() =>
      normalizePropSchema(
        { type: 'list', label: 'X', itemLabel: 'Item', fields: { title: { type: 'string', label: 'Title', copyEditable: true } } },
        state,
        'x'
      )
    ).toThrow(/only a component.s own text/);
    expect(() =>
      normalizePropSchema(
        { type: 'object', label: 'X', fields: { title: { type: 'string', label: 'Title', copyEditable: true } } },
        state,
        'x'
      )
    ).toThrow(/only a component.s own text/);
  });
});
