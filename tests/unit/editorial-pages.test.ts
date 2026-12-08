/**
 * Contributors' pages (#4337): the brief for a new or existing prose page and for a designed page's copy, and the edits
 * an approved answer makes, checked against the page as it is when it is applied.
 */
import { describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { AssetRecord, InstanceNode, PageDoc, ProjectState } from '@shared/types';
import type { DocumentPageBrief, PageCopyBrief } from '@shared/editorial/briefs';
import type { EditorialRichText } from '@shared/editorial/content';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { copyEditorBatchProblem } from '@engine/copy-editor';
import {
  compilePageProposal,
  documentPageRegions,
  extractDocumentPageBrief,
  extractPageCopyBrief,
  pageCopySlots,
  pageProposalAttachments,
  placeId,
  pageProposalPlaces
} from '@engine/editorial-pages';
import { placeToken } from '@shared/editorial/review';
import { fromEditorialRichText, toEditorialRichText } from '@engine/editorial-values';
import { DEFAULT_TEXT_MAX } from '@engine/values';
import { newId } from '@shared/editorial/bytes';
import { sameValue } from '@shared/same';

const para = (text: string): EditorialRichText[number] => ({ type: 'p', spans: [{ text }] });
const h2 = (text: string): EditorialRichText[number] => ({ type: 'h2', spans: [{ text }] });

const apply = (state: ProjectState, ops: EditOperation[]) => applyOperations(state, ops).state;
const instances = (page: PageDoc, state: ProjectState, componentId: string) =>
  page.rootIds
    .map((id) => page.nodes[id])
    .filter((n): n is InstanceNode => n?.kind === 'instance' && state.components[n.definitionId]?.componentId === componentId);

/** A blank Foundation site with one picture in the library. */
function site(): ProjectState {
  const state = createStarterState('blank', 'Acme', false);
  const pic: AssetRecord = {
    id: 'as_pic1',
    name: 'Pic',
    file: 'pic1.png',
    mime: 'image/png',
    bytes: 10,
    hash: 'h1',
    kind: 'image',
    createdAt: '2026-01-01T00:00:00.000Z',
    width: 10,
    height: 10
  };
  return { ...state, assets: { ...state.assets, assets: { ...state.assets.assets, [pic.id]: pic } } };
}

describe('a new prose page', () => {
  it('lands as a draft page made as an imported page is: the intro layout, a text section a part, its search text', async () => {
    const state = site();
    const brief = await extractDocumentPageBrief(state, { assignmentId: newId(), title: 'Privacy policy' });
    expect(brief.mode).toBe('create');
    expect(brief.snapshot.regions).toEqual([{ regionId: 'body', label: 'Text', blocks: [] }]);
    const draft = {
      title: 'Privacy Policy',
      routeHint: '/privacy/',
      seo: { title: 'Privacy at Acme', description: 'How Acme handles your data.' },
      regions: [{ regionId: 'body', blocks: [para('We keep little.'), h2('Cookies'), para('None.'), h2('Contact'), para('Write to us.')] }]
    };
    const r = await compilePageProposal(state, { brief, draft }, new Map(), { pageId: 'pg_privacy01' });
    if (!r.ok) throw new Error(r.problem);
    expect(r.copy).toBeNull();
    const after = apply(state, r.operations);
    const page = after.pages.pg_privacy01;
    expect(page).toMatchObject({ title: 'Privacy Policy', route: '/privacy/', draft: true });
    expect(page.seo).toMatchObject({ title: 'Privacy at Acme', description: 'How Acme handles your data.' });
    const [intro] = instances(page, after, 'intro.page');
    expect(intro.props.heading).toBe('Privacy Policy');
    const sections = instances(page, after, 'content.text');
    expect(sections.map((s) => s.props.heading)).toEqual(['', 'Cookies', 'Contact']);
    expect(sections.map((s) => s.props.body)).toEqual([
      [{ type: 'p', spans: [{ text: 'We keep little.' }] }],
      [{ type: 'p', spans: [{ text: 'None.' }] }],
      [{ type: 'p', spans: [{ text: 'Write to us.' }] }]
    ]);
    // Nothing else of the site changed: every other page as it was, the new one last in the order.
    expect(Object.keys(after.pages).sort()).toEqual([...Object.keys(state.pages), 'pg_privacy01'].sort());
    for (const id of Object.keys(state.pages)) expect(sameValue(after.pages[id], state.pages[id]), id).toBe(true);
    expect(after.site.pageOrder).toEqual([...state.site.pageOrder, 'pg_privacy01']);
    expect(sameValue(after.site.shell, state.site.shell)).toBe(true);
    // Accepted again, the page is there already.
    expect(await compilePageProposal(after, { brief, draft }, new Map(), { pageId: 'pg_privacy01' })).toMatchObject({ ok: false });
  });

  it('takes the owner’s title and address over the writer’s, and refuses prose a page cannot hold', async () => {
    const state = site();
    const brief = await extractDocumentPageBrief(state, { assignmentId: newId(), title: 'Terms' });
    const draft = {
      title: 'T',
      routeHint: '/t/',
      seo: { title: '', description: '' },
      regions: [{ regionId: 'body', blocks: [para('Hi'), { type: 'ul' as const, items: [[{ text: 'One' }]] }] }]
    };
    const r = await compilePageProposal(state, { brief, draft }, new Map(), {
      pageId: 'pg_terms001',
      title: 'Terms of use',
      route: '/terms/'
    });
    if (!r.ok) throw new Error(r.problem);
    const made = apply(state, r.operations);
    expect(made.pages.pg_terms001).toMatchObject({ title: 'Terms of use', route: '/terms/' });
    expect(instances(made.pages.pg_terms001, made, 'content.text')[0].props.body).toEqual([
      { type: 'p', spans: [{ text: 'Hi' }] },
      { type: 'ul', items: [[{ text: 'One' }]] }
    ]);
    const table = { type: 'table', rows: [[[{ text: 'a' }]]] } as EditorialRichText[number];
    const bad = await compilePageProposal(
      state,
      { brief, draft: { ...draft, regions: [{ regionId: 'body', blocks: [table] }] } },
      new Map(),
      {
        pageId: 'pg_terms002'
      }
    );
    expect(bad).toMatchObject({ ok: false, problem: expect.stringMatching(/tables/) });
  });

  it('goes on in another text section where one would hold more than a page’s text may', async () => {
    const state = site();
    const brief = await extractDocumentPageBrief(state, { assignmentId: newId(), title: 'Long' });
    const long = 'word '.repeat(2200).trim();
    const draft = {
      title: 'Long',
      routeHint: '/long/',
      seo: { title: '', description: '' },
      regions: [{ regionId: 'body', blocks: [para(long), para(long), para('End.')] }]
    };
    const r = await compilePageProposal(state, { brief, draft }, new Map(), { pageId: 'pg_long0001' });
    if (!r.ok) throw new Error(r.problem);
    const after = apply(state, r.operations);
    const bodies = instances(after.pages.pg_long0001, after, 'content.text').map((x) => x.props.body as unknown[]);
    expect(bodies.map((b) => b.length)).toEqual([1, 2]);
  });
});

/** A site with an imported-style prose page: its introduction and two text sections. */
async function prosePage() {
  const state = site();
  const brief = await extractDocumentPageBrief(state, { assignmentId: newId(), title: 'Seed' });
  const draft = {
    title: 'Terms',
    routeHint: '/terms/',
    seo: { title: 'Terms', description: 'The terms.' },
    regions: [{ regionId: 'body', blocks: [para('Intro words.'), h2('Refunds'), para('Within 30 days.')] }]
  };
  const r = await compilePageProposal(state, { brief, draft }, new Map(), { pageId: 'pg_terms001' });
  if (!r.ok) throw new Error(r.problem);
  return apply(state, r.operations);
}

describe('revising an existing prose page', () => {
  it('offers each text section’s body, and applies a revision of the chosen parts, its title and search text', async () => {
    const state = await prosePage();
    const regions = documentPageRegions(state, 'pg_terms001');
    const bodies = regions.filter((r) => r.locator.at === 'prop' && r.locator.prop === 'body');
    expect(bodies.map((r) => r.label)).toEqual([expect.any(String), 'Refunds']);
    const refunds = bodies[1];
    const brief = await extractDocumentPageBrief(state, {
      assignmentId: newId(),
      title: 'Update refunds',
      pageId: 'pg_terms001',
      regions: [refunds.regionId]
    });
    expect(brief.snapshot).toMatchObject({ title: 'Terms', routeHint: '/terms/', seo: { title: 'Terms', description: 'The terms.' } });
    expect(brief.snapshot.regions).toEqual([{ regionId: refunds.regionId, label: 'Refunds', blocks: [para('Within 30 days.')] }]);
    const draft = {
      title: 'Terms of sale',
      routeHint: '/terms/',
      seo: { title: 'Terms of sale', description: 'The terms.' },
      regions: [{ regionId: refunds.regionId, blocks: [para('Within 14 days.'), { type: 'ul', items: [[{ text: 'Unused' }]] }] }]
    } as const;
    const r = await compilePageProposal(state, { brief, draft: structuredClone(draft) as never }, new Map());
    if (!r.ok) throw new Error(r.problem);
    const after = apply(state, r.operations);
    const page = after.pages.pg_terms001;
    expect(page.title).toBe('Terms of sale');
    expect(page.seo.title).toBe('Terms of sale');
    expect(instances(page, after, 'intro.page')[0].props.heading).toBe('Terms of sale');
    const sections = instances(page, after, 'content.text');
    expect(sections[1].props.body).toEqual([
      { type: 'p', spans: [{ text: 'Within 14 days.' }] },
      { type: 'ul', items: [[{ text: 'Unused' }]] }
    ]);
    // The part not given to the writer is as it was.
    expect(sections[0].props.body).toEqual(instances(state.pages.pg_terms001, state, 'content.text')[0].props.body);

    // An introduction saying something of its own keeps it; one that is locked is never written.
    const intro = instances(state.pages.pg_terms001, state, 'intro.page')[0];
    const owner = { kind: 'page' as const, id: 'pg_terms001' };
    for (const ops of [
      [{ type: 'instance.setProp', owner, nodeId: intro.id, prop: 'heading', value: 'Our terms' }],
      [{ type: 'node.setLocked', owner, nodeId: intro.id, locked: true }]
    ] as EditOperation[][]) {
      const own = apply(state, ops);
      const b = await extractDocumentPageBrief(own, {
        assignmentId: newId(),
        title: 'Retitle',
        pageId: 'pg_terms001',
        regions: [refunds.regionId]
      });
      const res = await compilePageProposal(own, { brief: b, draft: structuredClone(draft) as never }, new Map());
      if (!res.ok) throw new Error(res.problem);
      const done = apply(own, res.operations);
      expect(done.pages.pg_terms001.title).toBe('Terms of sale');
      expect(instances(done.pages.pg_terms001, done, 'intro.page')[0].props.heading).toBe(
        instances(own.pages.pg_terms001, own, 'intro.page')[0].props.heading
      );
    }
  });

  it('lands a revision place by place: the owner chooses where both changed, and a part no longer there stops it (#4345)', async () => {
    const state = await prosePage();
    const [, refunds] = documentPageRegions(state, 'pg_terms001').filter((r) => r.locator.at === 'prop');
    const brief = await extractDocumentPageBrief(state, {
      assignmentId: newId(),
      title: 'Refunds',
      pageId: 'pg_terms001',
      regions: [refunds.regionId]
    });
    const draft = {
      title: 'Terms',
      routeHint: '/terms/',
      seo: brief.snapshot.seo,
      regions: [{ regionId: refunds.regionId, blocks: [para('New')] }]
    };
    const owner = { kind: 'page' as const, id: 'pg_terms001' };
    const nodeId = refunds.locator.nodeId;
    const edited = apply(state, [
      {
        type: 'instance.setProp',
        owner,
        nodeId,
        prop: 'body',
        value: [{ type: 'p', spans: [{ text: 'Within 60 days.' }] }]
      } as EditOperation
    ]);
    const place = `region:${refunds.regionId}`;
    expect(await compilePageProposal(edited, { brief, draft }, new Map())).toEqual({
      ok: false,
      problem: expect.any(String),
      conflicts: [{ id: place, reason: 'changed since the brief' }]
    });
    const current = pageProposalPlaces(edited, { brief, draft })!.find((p) => p.place === place)!;
    expect(current).toMatchObject({ writer: true, owner: true, current: [para('Within 60 days.')] });
    // The owner's choice there lands, the writer's words or their own; one made against another value is none.
    const writers = await compilePageProposal(edited, { brief, draft }, new Map(), undefined, [
      { place, take: 'writer', current: current.token }
    ]);
    if (!writers.ok) throw new Error(writers.problem);
    expect(writers.operations).toEqual([{ type: 'instance.setProp', owner, nodeId, prop: 'body', value: [para('New')] }]);
    const mine = await compilePageProposal(edited, { brief, draft }, new Map(), undefined, [
      { place, take: 'mine', current: current.token }
    ]);
    expect(mine).toMatchObject({ ok: true, operations: [] });
    expect(
      await compilePageProposal(edited, { brief, draft }, new Map(), undefined, [{ place, take: 'writer', current: placeToken([]) }])
    ).toMatchObject({ ok: false, conflicts: [{ id: place }] });
    // Keeping their own, then putting the place back as the brief had it: asked again, never taken for the writer's.
    expect(
      await compilePageProposal(state, { brief, draft }, new Map(), undefined, [{ place, take: 'mine', current: current.token }])
    ).toMatchObject({ ok: false, conflicts: [{ id: place }] });
    // The owner's change to a place the writer left alone stands, and the writer's change lands beside it.
    const retitled = apply(state, [{ type: 'page.update', pageId: 'pg_terms001', title: 'Legal' } as EditOperation]);
    const beside = await compilePageProposal(retitled, { brief, draft }, new Map());
    if (!beside.ok) throw new Error(beside.problem);
    const landed = apply(retitled, beside.operations).pages.pg_terms001;
    expect(landed.title).toBe('Legal');
    expect((landed.nodes[nodeId] as InstanceNode).props.body).toEqual([para('New')]);
    const removed = apply(state, [{ type: 'node.remove', owner, nodeId } as EditOperation]);
    expect(await compilePageProposal(removed, { brief, draft }, new Map())).toMatchObject({
      ok: false,
      conflicts: [{ id: place, reason: 'no longer on the page' }]
    });
    // Left out once the owner says so (the inbox sends it, having said so), and whatever else the writer changed lands.
    const gone = pageProposalPlaces(removed, { brief, draft })!.find((p) => p.place === place)!;
    expect(gone).toMatchObject({ writer: true, gone: 'no longer on the page' });
    const retitledDraft = { ...draft, title: 'Terms of trade' };
    const rest = await compilePageProposal(removed, { brief, draft: retitledDraft }, new Map(), undefined, [
      { place, take: 'mine', current: gone.token }
    ]);
    if (!rest.ok) throw new Error(rest.problem);
    expect(apply(removed, rest.operations).pages.pg_terms001.title).toBe('Terms of trade');
    // A part never offered is refused, as is a brief changed after it was issued.
    expect(
      await compilePageProposal(state, { brief, draft: { ...draft, regions: [{ regionId: 'body', blocks: [] }] } }, new Map())
    ).toMatchObject({ ok: false });
    const tampered = { ...brief, snapshot: { ...brief.snapshot, title: 'Other' } } as DocumentPageBrief;
    const forged = await compilePageProposal(state, { brief: tampered, draft }, new Map());
    expect(forged).toEqual({ ok: false, problem: expect.stringMatching(/not one this project issued/) });
  });
});

/** A site whose page holds a Foundation hero and text section, with a picture of the library in the hero. */
function designedPage() {
  let state = site();
  const owner = { kind: 'page' as const, id: 'pg_about001' };
  state = apply(state, [
    { type: 'page.create', pageId: 'pg_about001', title: 'About', route: '/about/' } as EditOperation,
    {
      type: 'node.insert',
      owner,
      newNodeId: 'n_hero0001',
      componentId: 'hero.split',
      props: { heading: 'We make bread', image: { assetId: 'as_pic1', alt: 'Bread' } }
    } as EditOperation,
    {
      type: 'node.insert',
      owner,
      newNodeId: 'n_text0001',
      componentId: 'content.text',
      props: { heading: 'Our story', body: [{ type: 'p', spans: [{ text: 'Since 1990.' }] }] }
    } as EditOperation,
    { type: 'page.update', pageId: 'pg_about001', seoTitle: 'About Acme' } as EditOperation
  ]);
  return { state, owner };
}

describe('a page-copy worksheet', () => {
  it('offers every piece of copy a Copy Editor may change, in reading order, each named by where it lives', async () => {
    const { state } = designedPage();
    const slots = pageCopySlots(state, 'pg_about001');
    const keys = slots.map((s) => s.locator);
    // The hero's own copy first, then the text section's, then the page's search text.
    const hero = keys.findIndex((l) => l.at === 'prop' && l.nodeId === 'n_hero0001' && l.prop === 'heading');
    const body = keys.findIndex((l) => l.at === 'prop' && l.nodeId === 'n_text0001' && l.prop === 'body');
    expect(hero).toBeGreaterThanOrEqual(0);
    expect(body).toBeGreaterThan(hero);
    expect(keys.slice(-2)).toEqual([
      { at: 'page', field: 'seoTitle' },
      { at: 'page', field: 'description' }
    ]);
    // Copy that shows nothing (the hero's unused button label) is not offered: a Copy Editor rewords, never adds.
    expect(keys.some((l) => l.at === 'prop' && l.nodeId === 'n_hero0001' && l.prop === 'primaryLabel')).toBe(false);
    // Nothing that is not copy: no link, no option, nothing of the shared header or footer.
    expect(slots.every((s) => ['text', 'richtext', 'image', 'cell'].includes(s.kind))).toBe(true);
    expect(slots.some((s) => s.locator.at === 'prop' && /link|href|url|tone|level/i.test(s.locator.prop))).toBe(false);

    const brief = await extractPageCopyBrief(state, { assignmentId: newId(), pageId: 'pg_about001', title: 'Refresh About' });
    expect(brief.target).toBe('page-copy');
    expect(brief.pageTitle).toBe('About');
    expect(brief.sections.at(-1)?.fields.map((f) => f.fieldId)).toEqual(['page:seoTitle', 'page:description']);
    const heading = brief.sections.flatMap((s) => s.fields).find((f) => f.fieldId === 'prop:n_hero0001:heading');
    expect(heading).toMatchObject({ kind: 'text', value: 'We make bread' });
    // A component's text carries the length the engine keeps of it (its own, or the default) and whether it keeps line
    // breaks, so the writer holds the field to both.
    for (const slot of slots) {
      if (slot.locator.at !== 'prop') continue;
      const node = state.pages.pg_about001.nodes[slot.locator.nodeId];
      const schema = node.kind === 'instance' ? state.components[node.definitionId].properties[slot.locator.prop] : undefined;
      if (schema?.type !== 'string') continue;
      expect(slot.maxLength).toBe(schema.maxLength ?? DEFAULT_TEXT_MAX);
      expect(slot.multiline).toBe(schema.multiline ? true : undefined);
    }
    expect(heading?.maxLength).toBeGreaterThan(0);
    // The same page gives the same worksheet IDs, whatever its values.
    const reworded = apply(state, [
      {
        type: 'instance.setProp',
        owner: { kind: 'page', id: 'pg_about001' },
        nodeId: 'n_hero0001',
        prop: 'heading',
        value: 'Other words'
      } as EditOperation
    ]);
    const again = await extractPageCopyBrief(reworded, { assignmentId: newId(), pageId: 'pg_about001', title: 'Again' });
    expect(again.sections.flatMap((s) => s.fields.map((f) => f.fieldId))).toEqual(
      brief.sections.flatMap((s) => s.fields.map((f) => f.fieldId))
    );
    // A locked section is no one's to change until it is unlocked.
    const locked = apply(state, [
      { type: 'node.setLocked', owner: { kind: 'page', id: 'pg_about001' }, nodeId: 'n_hero0001', locked: true } as EditOperation
    ]);
    expect(pageCopySlots(locked, 'pg_about001').some((s) => 'nodeId' in s.locator && s.locator.nodeId === 'n_hero0001')).toBe(false);
    expect(placeId({ at: 'list-item', nodeId: 'n', prop: 'items', itemId: 'x'.repeat(200), field: 'title' })).toMatch(
      /^list-item:h[0-9a-z]+$/
    );
  });

  it('names the address or number a list item’s link opens beside the words that may show it', async () => {
    const owner = { kind: 'page' as const, id: 'pg_about001' };
    const r = applyOperations(designedPage().state, [
      { type: 'node.insert', owner, parentId: null, componentId: 'contact.details' } as EditOperation
    ]);
    const nodeId = r.results[0].nodeId as string;
    const items = (r.state.pages.pg_about001.nodes[nodeId] as InstanceNode).props.items as Array<{
      id: string;
      link?: { type: string; target: string };
    }>;
    const email = items.find((it) => it.link?.type === 'email')!;
    const phone = items.find((it) => it.link?.type === 'tel')!;
    const plain = items.find((it) => it.link?.type !== 'email' && it.link?.type !== 'tel')!;
    expect([email, phone, plain].every(Boolean)).toBe(true);
    const slot = (itemId: string, field: string) =>
      pageCopySlots(r.state, 'pg_about001').find(
        (s) => s.locator.at === 'list-item' && s.locator.nodeId === nodeId && s.locator.itemId === itemId && s.locator.field === field
      );
    expect(slot(email.id, 'value')?.opens).toBe(email.link!.target.split('?')[0].trim().toLowerCase());
    expect(slot(phone.id, 'value')?.opens).toMatch(/^\d+$/);
    // Only the words beside the link: an item's label, and an item with no contact link, show nowhere it goes.
    expect(slot(email.id, 'label')?.opens).toBeUndefined();
    expect(slot(plain.id, 'value')?.opens).toBeUndefined();
    const brief = await extractPageCopyBrief(r.state, { assignmentId: newId(), pageId: 'pg_about001', title: 'Contact' });
    const fields = brief.sections.flatMap((s) => s.fields);
    expect(fields.find((f) => f.locator.at === 'list-item' && f.locator.itemId === email.id && f.locator.field === 'value')?.opens).toBe(
      slot(email.id, 'value')?.opens
    );
    expect(fields.find((f) => f.locator.at === 'list-item' && f.locator.itemId === phone.id && f.locator.field === 'value')?.opens).toBe(
      slot(phone.id, 'value')?.opens
    );
  });

  it('applies approved changes as a Copy Editor’s edits to that page alone, and they pass the Copy Editor check', async () => {
    const { state } = designedPage();
    const brief = await extractPageCopyBrief(state, { assignmentId: newId(), pageId: 'pg_about001', title: 'Refresh' });
    const draft = {
      changes: [
        { fieldId: 'prop:n_hero0001:heading', value: 'We bake bread' },
        { fieldId: 'prop:n_text0001:body', value: [para('Since 1991.')] },
        { fieldId: 'page:seoTitle', value: 'About Acme bakery' }
      ]
    };
    const r = await compilePageProposal(state, { brief, draft }, new Map());
    if (!r.ok) throw new Error(r.problem);
    expect(r.trusted).toEqual([]);
    expect(
      r.copy?.every((op) =>
        'owner' in op ? op.owner.kind === 'page' && op.owner.id === 'pg_about001' : op.type === 'page.update' && op.pageId === 'pg_about001'
      )
    ).toBe(true);
    const after = apply(state, r.operations);
    for (const id of Object.keys(state.pages)) if (id !== 'pg_about001') expect(sameValue(after.pages[id], state.pages[id]), id).toBe(true);
    expect(sameValue(after.site, state.site)).toBe(true);
    expect(copyEditorBatchProblem(state, after, r.copy!)).toBeNull();
    const page = after.pages.pg_about001;
    expect((page.nodes.n_hero0001 as InstanceNode).props.heading).toBe('We bake bread');
    expect((page.nodes.n_text0001 as InstanceNode).props.body).toEqual([{ type: 'p', spans: [{ text: 'Since 1991.' }] }]);
    expect(page.seo.title).toBe('About Acme bakery');
  });

  it('conflicts only where the owner changed the very field since the brief', async () => {
    const { state, owner } = designedPage();
    const brief = await extractPageCopyBrief(state, { assignmentId: newId(), pageId: 'pg_about001', title: 'Refresh' });
    const draft = { changes: [{ fieldId: 'prop:n_hero0001:heading', value: 'We bake bread' }] };
    // Elsewhere on the page: the change still applies.
    const elsewhere = apply(state, [
      { type: 'instance.setProp', owner, nodeId: 'n_text0001', prop: 'heading', value: 'Story' } as EditOperation
    ]);
    const ok = await compilePageProposal(elsewhere, { brief, draft }, new Map());
    if (!ok.ok) throw new Error(ok.problem);
    const both = apply(elsewhere, ok.operations).pages.pg_about001.nodes;
    expect((both.n_hero0001 as InstanceNode).props.heading).toBe('We bake bread');
    expect((both.n_text0001 as InstanceNode).props.heading).toBe('Story');
    // The same field: a conflict, and nothing to apply.
    const same = apply(state, [
      { type: 'instance.setProp', owner, nodeId: 'n_hero0001', prop: 'heading', value: 'Bread!' } as EditOperation
    ]);
    expect(await compilePageProposal(same, { brief, draft }, new Map())).toEqual({
      ok: false,
      problem: expect.any(String),
      conflicts: [{ id: 'prop:n_hero0001:heading', reason: 'changed since the brief' }]
    });
    // A field handed back as it was given is no change, so the owner's edit there stands in the way of nothing.
    const echoed = {
      changes: [...draft.changes.map((c) => ({ ...c, value: 'We make bread' })), { fieldId: 'page:seoTitle', value: 'About us' }]
    };
    const kept = await compilePageProposal(same, { brief, draft: echoed }, new Map());
    if (!kept.ok) throw new Error(kept.problem);
    expect(kept.operations).toEqual([{ type: 'page.update', pageId: 'pg_about001', seoTitle: 'About us' }]);
    // Clearing a field is not a Copy Editor's to do.
    const cleared = { changes: [{ fieldId: 'prop:n_hero0001:heading', value: ' ' }] };
    expect(await compilePageProposal(state, { brief, draft: cleared }, new Map())).toMatchObject({
      ok: false,
      problem: expect.stringMatching(/clear/)
    });
    const gone = apply(state, [{ type: 'node.remove', owner, nodeId: 'n_hero0001' } as EditOperation]);
    expect(await compilePageProposal(gone, { brief, draft }, new Map())).toMatchObject({
      ok: false,
      conflicts: [{ id: 'prop:n_hero0001:heading', reason: 'no longer on the page as copy to change' }]
    });
    // The owner's choice where both changed the field (#4345): bound to what the field holds now.
    const field = pageProposalPlaces(same, { brief, draft })!.find((p) => p.place === 'prop:n_hero0001:heading')!;
    expect(field).toMatchObject({ base: 'We make bread', current: 'Bread!', proposed: 'We bake bread', writer: true, owner: true });
    const taken = await compilePageProposal(same, { brief, draft }, new Map(), undefined, [
      { place: field.place, take: 'writer', current: field.token }
    ]);
    if (!taken.ok) throw new Error(taken.problem);
    expect((apply(same, taken.operations).pages.pg_about001.nodes.n_hero0001 as InstanceNode).props.heading).toBe('We bake bread');
    expect(
      await compilePageProposal(same, { brief, draft }, new Map(), undefined, [{ place: field.place, take: 'mine', current: field.token }])
    ).toMatchObject({ ok: true, operations: [] });
    // A field the owner changed to just what the writer proposed is landed already: no conflict, nothing to do.
    const agreed = apply(state, [
      { type: 'instance.setProp', owner, nodeId: 'n_hero0001', prop: 'heading', value: 'We bake bread' } as EditOperation
    ]);
    expect(await compilePageProposal(agreed, { brief, draft }, new Map())).toMatchObject({ ok: true, operations: [] });
  });

  it('places a picture the writer attached once it is in the library, and only a library picture the brief showed', async () => {
    const { state } = designedPage();
    const slot = pageCopySlots(state, 'pg_about001').find((s) => s.kind === 'image');
    expect(slot).toBeDefined();
    const brief = (await extractPageCopyBrief(state, { assignmentId: newId(), pageId: 'pg_about001', title: 'Pictures' })) as PageCopyBrief;
    const field = brief.sections.flatMap((s) => s.fields).find((f) => f.kind === 'image')!;
    const att = newId();
    const draft = { changes: [{ fieldId: field.fieldId, value: { source: { attachmentId: att }, alt: 'Our oven' } }] };
    expect(pageProposalAttachments({ brief, draft })).toEqual([att]);
    // Not promoted: refused rather than placed as nothing.
    expect(await compilePageProposal(state, { brief, draft }, new Map())).toMatchObject({
      ok: false,
      problem: expect.stringMatching(/library/)
    });
    const promoted = {
      ...state,
      assets: { ...state.assets, assets: { ...state.assets.assets, as_new: { ...state.assets.assets.as_pic1, id: 'as_new' } } }
    };
    const r = await compilePageProposal(promoted, { brief, draft }, new Map([[att, 'as_new']]));
    if (!r.ok) throw new Error(r.problem);
    const after = apply(promoted, r.operations);
    const l = field.locator as { nodeId: string; prop: string };
    expect((after.pages.pg_about001.nodes[l.nodeId] as InstanceNode).props[l.prop]).toMatchObject({ assetId: 'as_new', alt: 'Our oven' });
  });
});

describe('editorial values', () => {
  it('carry rich text, links and pictures out to a brief and back unchanged', () => {
    const blocks = [
      { type: 'p', spans: [{ text: 'See ' }, { text: 'us', strong: true, link: { type: 'page', target: 'pg_home', newTab: true } }] },
      { type: 'ul', items: [[{ text: 'one' }]] },
      { type: 'image', assetId: 'as_pic1', alt: 'A', caption: 'C' },
      { type: 'table', rows: [[[{ text: 'a' }]]], head: true }
    ] as const;
    const out = toEditorialRichText(structuredClone(blocks) as never);
    expect(out[0]).toEqual({
      type: 'p',
      spans: [{ text: 'See ' }, { text: 'us', strong: true, link: { type: 'page', target: 'pg_home', newTab: true } }]
    });
    expect(out[2]).toEqual({ type: 'image', image: { source: { assetId: 'as_pic1' }, alt: 'A' }, caption: 'C' });
    expect(fromEditorialRichText(out, (s) => ('assetId' in s ? s.assetId : null))).toEqual(blocks);
  });
});
